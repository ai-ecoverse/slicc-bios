import assert from 'node:assert/strict';
import test from 'node:test';
import { guardProtected, SIGNIN_HELD } from '../../src/seed/guard.js';
import { hold, isHeld } from '../../src/seed/held.js';
import { flush, plainFrame, protectedOrigin, protocol } from './guard-ordering-fixture.mjs';

const CROSS = 'https://cross.invalid/inner';
const SECRET = `${protectedOrigin}/vault/secret-frame`;
const NESTED = 'https://nested.invalid/inside-protected';
const REFUSED = /slicc: refused/;

const settle = async (rounds = 200) => {
  for (let i = 0; i < rounds; i += 1) await flush();
};

const frameAt = (id, parentId, url) => ({
  id,
  ...(parentId ? { parentId } : {}),
  loaderId: `${id}-loader`,
  url,
  securityOrigin: URL.canParse(url) && url.startsWith('http') ? new URL(url).origin : '://',
});

function listing(raw, infos) {
  const send = raw.send.bind(raw);
  raw.send = (text) => {
    const message = JSON.parse(text);
    if (message.method !== 'Target.getTargets') return send(text);
    queueMicrotask(() =>
      raw.onmessage(
        JSON.stringify({ id: message.id, result: { targetInfos: infos().map((i) => i.info) } })
      )
    );
  };
  return raw;
}

function setup(t) {
  const p = protocol(t, (raw, own) =>
    guardProtected(
      listing(raw, () => [...p.targets.values()]),
      own
    )
  );
  return p;
}

async function placedPage(t, id = 'root', url) {
  const p = setup(t);
  const root = p.target(id, 'page', {
    ...plainFrame(id),
    ...(url ? { url, securityOrigin: new URL(url).origin } : {}),
    loaderId: `${id}-loader`,
  });
  const session = await p.attach(id);
  return { p, root, session };
}

function frame(p, id, url, parentId, reported = parentId) {
  return p.target(id, 'iframe', frameAt(id, parentId, url), reported);
}

async function attachUnder(p, id, owner) {
  const sessionId = `client-${id}`;
  p.sessions.set(sessionId, id);
  p.emit({
    method: 'Target.attachedToTarget',
    sessionId: owner,
    params: { sessionId, targetInfo: p.targets.get(id).info, waitingForDebugger: true },
  });
  await settle();
  return sessionId;
}

const shown = (p, sessionId) =>
  p.delivered.some(
    (message) =>
      message.method === 'Target.attachedToTarget' && message.params?.sessionId === sessionId
  );
const detachedTo = (p, sessionId) =>
  p.delivered.some(
    (message) =>
      message.method === 'Target.detachedFromTarget' && message.params?.sessionId === sessionId
  );
const cutInChrome = (p, sessionId) =>
  p.sent.some(
    (message) =>
      message.method === 'Target.detachFromTarget' && message.params?.sessionId === sessionId
  );
const leaks = (p, ...values) =>
  values.filter((value) => JSON.stringify(p.delivered).includes(value));
const listed = async (p, id) =>
  (await p.send('Target.getTargets', {})).result.targetInfos.some((info) => info.targetId === id);
const evaluate = (p, sessionId) =>
  p.send('Runtime.evaluate', { expression: 'window.parent.postMessage("x", "*")' }, sessionId);

async function reachable(p, id) {
  assert.equal(await listed(p, id), true, `${id} is listed`);
  assert.equal(
    (await p.send('Target.getTargetInfo', { targetId: id })).error,
    undefined,
    `getTargetInfo of ${id} answers`
  );
  const attached = await p.send('Target.attachToTarget', { targetId: id, flatten: true });
  assert.equal(attached.error, undefined, `attaching ${id} succeeds`);
  assert.equal((await evaluate(p, attached.result.sessionId)).error, undefined);
}

async function unreachable(p, id) {
  assert.equal(await listed(p, id), false, `${id} is not listed`);
  assert.match(
    (await p.send('Target.getTargetInfo', { targetId: id })).error?.message ?? '',
    REFUSED,
    `getTargetInfo of ${id} is refused`
  );
  const attached = await p.send('Target.attachToTarget', { targetId: id, flatten: true });
  assert.match(attached.error?.message ?? '', REFUSED, `attaching ${id} is refused`);
}

test('an ordinary iframe nested inside a protected iframe is ordinary: shown, listed, discovered and attachable, while the protected iframe stays hidden', async (t) => {
  const { p, session } = await placedPage(t);
  frame(p, 'secret', SECRET, 'root');
  frame(p, 'nested', NESTED, 'secret');
  const secret = await attachUnder(p, 'secret', session);
  assert.ok(!shown(p, secret), 'the protected iframe is never shown');
  assert.ok(cutInChrome(p, secret), 'the protected iframe is detached');
  const child = await attachUnder(p, 'nested', session);
  assert.ok(shown(p, child), 'the nested iframe is shown');
  assert.ok(!cutInChrome(p, child), 'the nested iframe stays attached');
  assert.equal((await evaluate(p, child)).error, undefined);
  await reachable(p, 'nested');
  await unreachable(p, 'secret');
  frame(p, 'cross', CROSS, 'root');
  for (const id of ['secret', 'nested', 'cross'])
    p.emit({ method: 'Target.targetCreated', params: { targetInfo: p.targets.get(id).info } });
  await settle();
  const created = p.delivered
    .filter((message) => message.method === 'Target.targetCreated')
    .map((message) => message.params.targetInfo.targetId);
  assert.deepEqual(created, ['nested', 'cross'], 'both ordinary iframes are discovered');
  assert.deepEqual(leaks(p, SECRET), []);
});

test("an inherited srcdoc iframe whose tree reports seven's origin is unlisted and unattachable", async (t) => {
  const p = setup(t);
  p.target('seven', 'page', {
    ...plainFrame('seven'),
    url: `${protectedOrigin}/os/`,
    securityOrigin: protectedOrigin,
  });
  for (const id of ['sprinkle', 'framed']) {
    const child = frame(p, id, 'about:srcdoc', 'seven', null);
    child.tree.frame.securityOrigin = protectedOrigin;
    if (id === 'framed') child.info.parentFrameId = 'seven';
  }
  await unreachable(p, 'sprinkle');
  await unreachable(p, 'framed');
  assert.ok(
    !p.clients().some((message) => message.method === 'Runtime.evaluate'),
    'no command reaches the sprinkle frame'
  );
  await unreachable(p, 'seven');
  assert.deepEqual(leaks(p, protectedOrigin), []);
});

test('a srcdoc target in an ordinary page stays visible and attachable', {
  timeout: 5000,
}, async (t) => {
  const { p } = await placedPage(t);
  frame(p, 'srcdoc-child', 'about:srcdoc', 'root');
  await reachable(p, 'srcdoc-child');
});

for (const protectedPage of [false, true]) {
  test(`iframe discovery verifies the embedding page before announcing an empty URL: protected=${protectedPage}`, {
    timeout: 5000,
  }, async (t) => {
    const p = setup(t);
    p.target('owner', 'page', frameAt('owner', undefined, protectedPage ? SECRET : CROSS));
    const child = frame(p, 'provisional-srcdoc', '', 'owner');
    child.info.parentFrameId = 'owner';
    const g = p.inner();
    const hint = g.targetHint.bind(g);
    let done;
    t.mock.method(g, 'targetHint', (message) => {
      const work = hint(message);
      done.resolve(work);
      return work;
    });
    const announce = async (method) => {
      done = Promise.withResolvers();
      const mark = p.delivered.length;
      p.emit({ method, params: { targetInfo: { ...child.info } } });
      await done.promise;
      return p.delivered
        .slice(mark)
        .filter((m) => m.params?.targetInfo?.targetId === child.info.targetId)
        .map((m) => m.method);
    };
    assert.deepEqual(
      await announce('Target.targetCreated'),
      protectedPage ? [] : ['Target.targetCreated']
    );
    child.info.url = child.tree.frame.url = 'about:srcdoc';
    child.tree.frame.securityOrigin = protectedPage ? protectedOrigin : new URL(CROSS).origin;
    assert.deepEqual(
      await announce('Target.targetInfoChanged'),
      protectedPage ? [] : ['Target.targetInfoChanged']
    );
  });
}

test('an ordinary iframe with no parentId is admitted once its frame ancestry is recorded from its ordinary page', async (t) => {
  const { p, session } = await placedPage(t);
  frame(p, 'cross', CROSS, 'root', null);
  p.emit({
    sessionId: session,
    method: 'Page.frameAttached',
    params: { frameId: 'cross', parentFrameId: 'root' },
  });
  await settle();
  const attached = await p.send('Target.attachToTarget', { targetId: 'cross', flatten: true });
  assert.equal(attached.error, undefined);
  assert.equal((await evaluate(p, attached.result.sessionId)).error, undefined);
});

test('an iframe with no parent from any source is ordinary: listed and attachable', async (t) => {
  const { p } = await placedPage(t);
  frame(p, 'orphan', CROSS, null, null);
  frame(p, 'orphan-secret', SECRET, null, null);
  await reachable(p, 'orphan');
  await unreachable(p, 'orphan-secret');
});

test("an iframe attached from the browser session stays drivable when its owning page's session is cut", async (t) => {
  const { p, root, session } = await placedPage(t);
  frame(p, 'cross', CROSS, 'root');
  const attached = await p.send('Target.attachToTarget', { targetId: 'cross', flatten: true });
  const child = attached.result.sessionId;
  assert.equal((await evaluate(p, child)).error, undefined);
  root.info.url = SECRET;
  root.tree.frame = { ...root.tree.frame, url: SECRET, securityOrigin: protectedOrigin };
  p.emit({ method: 'Target.targetInfoChanged', params: { targetInfo: root.info } });
  await settle();
  assert.ok(detachedTo(p, session), 'the page session is cut');
  assert.ok(!detachedTo(p, child), 'the separately attached iframe session is kept');
  assert.ok(!cutInChrome(p, child), 'the separately attached iframe is not detached');
  assert.equal((await evaluate(p, child)).error, undefined);
});

test('an iframe attached from the browser session keeps taking commands once its owning page turns protected, with no event about it', async (t) => {
  const { p, root } = await placedPage(t);
  frame(p, 'cross', CROSS, 'root');
  const attached = await p.send('Target.attachToTarget', { targetId: 'cross', flatten: true });
  const child = attached.result.sessionId;
  assert.equal((await evaluate(p, child)).error, undefined);
  root.info.url = SECRET;
  assert.equal((await evaluate(p, child)).error, undefined);
  assert.ok(!cutInChrome(p, child), 'the iframe session is kept');
  assert.deepEqual(leaks(p, SECRET), []);
});

test('an iframe stops taking commands once its owning page is explicitly held', async (t) => {
  const { p } = await placedPage(t, 'owner');
  frame(p, 'held-cross', CROSS, 'owner');
  const attached = await p.send('Target.attachToTarget', { targetId: 'held-cross', flatten: true });
  const child = attached.result.sessionId;
  assert.equal((await evaluate(p, child)).error, undefined);
  hold('owner');
  const before = p.sent.length;
  assert.equal((await evaluate(p, child)).error?.message, SIGNIN_HELD);
  assert.equal(
    p.clients(before).some((m) => m.method === 'Runtime.evaluate'),
    false
  );
});

test('an iframe whose reported parent disagrees with the session it attached under is ordinary and shown', async (t) => {
  const { p, session } = await placedPage(t);
  p.target('other', 'page');
  frame(p, 'cross', CROSS, 'root', 'other');
  const child = await attachUnder(p, 'cross', session);
  assert.ok(shown(p, child), 'the iframe is shown');
  assert.ok(!cutInChrome(p, child));
  assert.equal((await evaluate(p, child)).error, undefined);
});

for (const reserved of [false, true]) {
  for (const before of [false, true]) {
    test(`an iframe without a reported parentId follows its placed owner, not the carrying session: owner held ${reserved}, before attach ${before}`, async (t) => {
      const p = setup(t),
        id = `placed-${reserved}-${before}`,
        owner = id + '-owner',
        carrier = id + '-carrier',
        child = id + '-child';
      const root = 'physical-' + owner;
      p.target(owner, 'page', { ...plainFrame(root), loaderId: 'owner' });
      await p.attach(owner);
      p.target(carrier);
      const transport = await p.attach(carrier);
      frame(p, child, CROSS, root, null);
      const reserve = () => hold(reserved ? owner : carrier);
      if (before) reserve();
      const session = await attachUnder(p, child, transport);
      if (before && reserved) assert.ok(!shown(p, session));
      if (!before) reserve();
      const mark = p.sent.length;
      const read = await p.send('Runtime.evaluate', { expression: 'document.title' }, session);
      assert.equal(isHeld(child), reserved);
      if (reserved) {
        assert.equal(read.error?.message, SIGNIN_HELD);
        assert.ok(!p.clients(mark).some((m) => m.method === 'Runtime.evaluate'));
      } else {
        const direct = await p.attach(child);
        assert.equal(
          (await p.send('Runtime.evaluate', { expression: 'document.title' }, direct)).error,
          undefined
        );
      }
    });
  }
}

test('an ordinary iframe that finishes placement under a page session the guard already cut is not published on that session but stays reachable', async (t) => {
  const { p, root, session } = await placedPage(t);
  frame(p, 'cross', CROSS, 'root');
  root.info.url = SECRET;
  root.tree.frame = { ...root.tree.frame, url: SECRET, securityOrigin: protectedOrigin };
  p.emit({ method: 'Target.targetInfoChanged', params: { targetInfo: root.info } });
  await settle();
  assert.ok(detachedTo(p, session));
  const child = await attachUnder(p, 'cross', session);
  assert.ok(!shown(p, child), 'the cut session carries no new attachment');
  await reachable(p, 'cross');
  assert.deepEqual(leaks(p, SECRET), []);
});

test('a shown iframe is cut with the page session it attached under', async (t) => {
  const { p, root, session } = await placedPage(t);
  frame(p, 'cross', CROSS, 'root');
  const child = await attachUnder(p, 'cross', session);
  assert.ok(shown(p, child));
  root.info.url = SECRET;
  root.tree.frame = { ...root.tree.frame, url: SECRET, securityOrigin: protectedOrigin };
  p.emit({ method: 'Target.targetInfoChanged', params: { targetInfo: root.info } });
  await settle();
  assert.ok(detachedTo(p, child));
  assert.match((await evaluate(p, child)).error?.message ?? '', REFUSED);
});

test('an ordinary iframe whose parent frame is a same-process subframe is admitted through the recorded frame chain', async (t) => {
  const { p, session } = await placedPage(t);
  frame(p, 'cross', CROSS, 'sub', null);
  for (const [frameId, parentFrameId] of [
    ['sub', 'root'],
    ['cross', 'sub'],
  ])
    p.emit({
      sessionId: session,
      method: 'Page.frameAttached',
      params: { frameId, parentFrameId },
    });
  await settle();
  const attached = await p.send('Target.attachToTarget', { targetId: 'cross', flatten: true });
  assert.equal(attached.error, undefined);
});

test('a target hint about a shown iframe re-judges it, and one under a page that turned protected stays drivable', async (t) => {
  const { p, root, session } = await placedPage(t);
  frame(p, 'cross', CROSS, 'root');
  const child = await attachUnder(p, 'cross', session);
  assert.ok(shown(p, child));
  p.emit({
    method: 'Target.targetInfoChanged',
    params: { targetInfo: { targetId: 'cross', url: CROSS } },
  });
  p.target('ghost', 'page');
  p.emit({
    method: 'Target.targetInfoChanged',
    params: { targetInfo: { targetId: 'ghost', url: CROSS } },
  });
  await settle();
  assert.equal((await evaluate(p, child)).error, undefined);
  frame(p, 'inner', CROSS, 'cross');
  const nested = await attachUnder(p, 'inner', child);
  assert.ok(shown(p, nested));
  root.info.url = SECRET;
  p.emit({
    method: 'Target.targetInfoChanged',
    params: { targetInfo: p.targets.get('inner').info },
  });
  await settle();
  assert.equal((await evaluate(p, nested)).error, undefined);
});

test('an ordinary iframe under a protected frame in the recorded chain is ordinary', async (t) => {
  const { p, session } = await placedPage(t);
  frame(p, 'cross', CROSS, 'secret-sub', null);
  p.emit({
    sessionId: session,
    method: 'Page.frameNavigated',
    params: {
      frame: {
        id: 'secret-sub',
        parentId: 'root',
        loaderId: 'l',
        url: SECRET,
        securityOrigin: protectedOrigin,
      },
    },
  });
  p.emit({
    sessionId: session,
    method: 'Page.frameAttached',
    params: { frameId: 'cross', parentFrameId: 'secret-sub' },
  });
  await settle();
  await reachable(p, 'cross');
  assert.deepEqual(leaks(p, SECRET), []);
});

test('an iframe session refuses commands once Chrome has detached the session it attached under', async (t) => {
  const { p, session } = await placedPage(t);
  frame(p, 'cross', CROSS, 'root');
  const child = await attachUnder(p, 'cross', session);
  assert.ok(shown(p, child));
  p.emit({ method: 'Target.detachedFromTarget', params: { sessionId: session } });
  await settle();
  assert.match((await evaluate(p, child)).error?.message ?? '', REFUSED);
});

test("an ordinary iframe whose parent frame is a page's root frame under another id is admitted through that page", async (t) => {
  const p = setup(t);
  p.target('host', 'page', { ...plainFrame('host-root'), loaderId: 'host-loader' });
  await p.attach('host');
  frame(p, 'kid', CROSS, 'host-root', null).info.parentFrameId = 'host-root';
  const attached = await p.send('Target.attachToTarget', { targetId: 'kid', flatten: true });
  assert.equal(attached.error, undefined);
});

for (const shape of ['parentId', 'recorded parent frame'])
  test(`an iframe named by a browser-level request stays ordinary once its owner turns protected without an event (${shape})`, async (t) => {
    const p = setup(t);
    const byFrame = shape !== 'parentId';
    const owner = p.target('stale-owner', 'page', {
      ...plainFrame(byFrame ? 'stale-owner-root' : 'stale-owner'),
      loaderId: 'stale-loader',
    });
    await p.attach('stale-owner');
    const child = frame(p, 'stale-frame', CROSS, null, byFrame ? null : 'stale-owner');
    if (byFrame) child.info.parentFrameId = 'stale-owner-root';
    assert.equal(
      (await p.send('Target.getTargetInfo', { targetId: 'stale-frame' })).error,
      undefined
    );
    owner.info.url = `${protectedOrigin}/os/`;
    assert.equal(
      (await p.send('Target.getTargetInfo', { targetId: 'stale-frame' })).error,
      undefined
    );
    const attached = await p.send('Target.attachToTarget', {
      targetId: 'stale-frame',
      flatten: true,
    });
    assert.equal(attached.error, undefined);
    assert.equal((await evaluate(p, attached.result.sessionId)).error, undefined);
  });

test('a new ordinary iframe attachment under an owner that turned protected without an event is published, a protected one is not', async (t) => {
  const { p, root, session } = await placedPage(t, 'quiet-owner');
  frame(p, 'quiet-frame', CROSS, 'quiet-owner');
  frame(p, 'quiet-secret', SECRET, 'quiet-owner');
  root.info.url = `${protectedOrigin}/os/`;
  const child = await attachUnder(p, 'quiet-frame', session);
  assert.ok(shown(p, child), 'the ordinary iframe attachment is published');
  assert.ok(!cutInChrome(p, child), 'the ordinary iframe stays attached');
  const secret = await attachUnder(p, 'quiet-secret', session);
  assert.ok(!shown(p, secret), 'the protected iframe attachment is never published');
  assert.ok(cutInChrome(p, secret), 'the protected iframe is detached');
  assert.deepEqual(leaks(p, SECRET), []);
});

test('an iframe two levels below an owner that turns protected without an event keeps taking commands', async (t) => {
  const { p, root } = await placedPage(t, 'deep-owner');
  frame(p, 'deep-mid', CROSS, 'deep-owner');
  frame(p, 'deep-kid', NESTED, 'deep-mid');
  const attached = await p.send('Target.attachToTarget', { targetId: 'deep-kid', flatten: true });
  const child = attached.result.sessionId;
  assert.equal((await evaluate(p, child)).error, undefined);
  root.info.url = `${protectedOrigin}/os/`;
  assert.equal((await evaluate(p, child)).error, undefined);
  assert.equal((await p.send('Target.getTargetInfo', { targetId: 'deep-kid' })).error, undefined);
});

test('an iframe whose middle ancestor turns held without an event is reserved', async (t) => {
  const { p } = await placedPage(t, 'held-top');
  frame(p, 'held-mid', CROSS, 'held-top');
  frame(p, 'held-low', NESTED, 'held-mid');
  const attached = await p.send('Target.attachToTarget', { targetId: 'held-low', flatten: true });
  const child = attached.result.sessionId;
  assert.equal((await evaluate(p, child)).error, undefined);
  hold('held-mid');
  assert.equal((await evaluate(p, child)).error?.message, SIGNIN_HELD);
});

for (const [variant, url, origin] of [
  ['an https', NESTED, new URL(NESTED).origin],
  ['a sandboxed srcdoc', 'about:srcdoc', 'null'],
])
  test(`${variant} grandchild attached on the never-published session of its protected parent never carries that session id`, async (t) => {
    const { p, session } = await placedPage(t);
    frame(p, 'secret', SECRET, 'root');
    const entry = frame(p, 'nested', url, 'secret');
    entry.tree.frame = { ...entry.tree.frame, securityOrigin: origin };
    const secret = await attachUnder(p, 'secret', session);
    assert.ok(!shown(p, secret), 'the protected iframe is never shown');
    const child = await attachUnder(p, 'nested', secret);
    assert.ok(
      !p.delivered.some((message) => JSON.stringify(message).includes(secret)),
      'no delivered envelope or param names the protected session'
    );
    assert.equal(shown(p, child), false, 'the hidden parent session carries no attachment');
    await reachable(p, 'nested');
    await unreachable(p, 'secret');
    assert.ok(child);
    assert.deepEqual(leaks(p, SECRET), []);
  });
