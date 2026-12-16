import assert from 'node:assert/strict';
import test from 'node:test';
import { hold } from '../../src/seed/held.js';
import { eventually } from './bios.mjs';
import { flush, plainFrame, protectedOrigin, protocol } from './guard-ordering-fixture.mjs';
import { assertSealedTree } from './guard-tree-expectations.mjs';

const { FAILED, guardProtected, PROTECTED, SIGNIN_HELD } = await import(
  process.env.GUARD_SOURCE ?? '../../src/seed/guard.js'
);

const SEVEN = `${protectedOrigin}/os/`;
const VAULT = 'https://vault.sliccy.ai/unlock';
const CROSS = 'https://cross.invalid/inner';
const REFUSED = /slicc: refused/;

const settle = async (rounds = 200) => {
  for (let i = 0; i < rounds; i += 1) await flush();
};

const originOf = (url) =>
  URL.canParse(url) && url.startsWith('http') ? new URL(url).origin : '://';

const frameAt = (id, parentId, url, extra = {}) => ({
  id,
  ...(parentId ? { parentId } : {}),
  loaderId: `${id}-loader`,
  url,
  securityOrigin: originOf(url),
  ...extra,
});

function listing(raw, infos) {
  const send = raw.send.bind(raw);
  raw.send = (text) => {
    const message = JSON.parse(text);
    const unknown =
      message.method === 'Target.getTargetInfo' &&
      !infos().some((i) => i.info.targetId === message.params?.targetId);
    if (unknown) {
      queueMicrotask(() =>
        raw.onmessage(
          JSON.stringify({
            id: message.id,
            ...(message.sessionId ? { sessionId: message.sessionId } : {}),
            error: { code: -32602, message: 'No target with given id found' },
          })
        )
      );
      return;
    }
    if (message.method !== 'Target.getTargets') return send(text);
    queueMicrotask(() =>
      raw.onmessage(
        JSON.stringify({ id: message.id, result: { targetInfos: infos().map((i) => i.info) } })
      )
    );
  };
  return raw;
}

function setup(t, route, visible = () => true) {
  const p = protocol(t, (raw, own) =>
    guardProtected(
      listing(raw, () => [...p.targets.values()].filter(({ info }) => visible(info))),
      own,
      undefined,
      route
    )
  );
  return p;
}

function page(p, id, url) {
  return p.target(id, 'page', {
    ...plainFrame(id),
    url,
    securityOrigin: originOf(url),
    loaderId: `${id}-loader`,
  });
}

async function underPage(t, url = 'https://ordinary.invalid/page') {
  const p = setup(t);
  page(p, 'root', url);
  const session =
    url.startsWith(protectedOrigin) || url === VAULT ? undefined : await p.attach('root');
  return { p, session };
}

function frame(p, id, url, parentId, extra, title) {
  const entry = p.target(id, 'iframe', frameAt(id, parentId, url, extra), parentId);
  if (title) entry.info.title = title;
  return entry;
}

async function attachUnder(p, id, owner) {
  const sessionId = `client-${id}`;
  p.sessions.set(sessionId, id);
  p.emit({
    method: 'Target.attachedToTarget',
    ...(owner ? { sessionId: owner } : {}),
    params: { sessionId, targetInfo: { ...p.targets.get(id).info }, waitingForDebugger: false },
  });
  await settle();
  return sessionId;
}

const shownInfo = (p, sessionId) =>
  p.delivered.find(
    (message) =>
      message.method === 'Target.attachedToTarget' && message.params?.sessionId === sessionId
  )?.params.targetInfo;
const cutInChrome = (p, sessionId) =>
  p.sent.some(
    (message) =>
      message.method === 'Target.detachFromTarget' && message.params?.sessionId === sessionId
  );
const listed = async (p, id) =>
  (await p.send('Target.getTargets', {})).result.targetInfos.find((info) => info.targetId === id);
const evaluate = (p, sessionId) =>
  p.send('Runtime.evaluate', { expression: 'document.title' }, sessionId);
const leaks = (p, value) => JSON.stringify(p.delivered).includes(value);

async function guarded(p, id, child, secret) {
  assert.equal(shownInfo(p, child), undefined, `${id} is never shown`);
  assert.ok(cutInChrome(p, child), `${id} is detached in Chrome`);
  assert.equal(await listed(p, id), undefined, `${id} is not listed`);
  assert.match(
    (await p.send('Target.getTargetInfo', { targetId: id })).error?.message ?? '',
    REFUSED
  );
  const attached = await p.send('Target.attachToTarget', { targetId: id, flatten: true });
  assert.match(attached.error?.message ?? '', REFUSED, `attaching ${id} is refused`);
  assert.equal(leaks(p, secret), false, `${secret} never reaches the client`);
}

async function mixedPage(p, session) {
  assert.equal((await evaluate(p, session)).error, undefined, 'the ordinary root remains ordinary');
  const shot = await p.send('Page.captureScreenshot', {}, session);
  assert.match(
    shot.error?.message ?? '',
    REFUSED,
    'the page-wide capture stays locked for a known protected child'
  );
  assert.ok(await listed(p, 'root'), 'the ordinary page stays listed');
  const requestId = `parent-request-${p.delivered.length}`;
  p.emit({
    method: 'Network.requestWillBeSent',
    sessionId: session,
    params: {
      requestId,
      loaderId: 'root',
      frameId: 'root',
      documentURL: 'https://ordinary.invalid/page',
      request: { url: 'https://ordinary.invalid/data', method: 'GET', headers: {} },
      timestamp: 1,
      wallTime: 1,
      initiator: { type: 'other' },
      type: 'Fetch',
    },
  });
  await settle();
  assert.ok(
    p.delivered.some(
      ({ method, params }) =>
        method === 'Network.requestWillBeSent' && params?.requestId === requestId
    ),
    'the ordinary page keeps its own network events'
  );
}

async function ordinary(p, id, child, url, title, sealed = false) {
  const info = shownInfo(p, child);
  assert.ok(info, `${id} is shown`);
  assert.equal(info.url, url, `${id} is shown with its own URL`);
  if (title) assert.equal(info.title, title, `${id} is shown with its own title`);
  assert.ok(!cutInChrome(p, child), `${id} is not detached`);
  const entry = await listed(p, id);
  assert.equal(entry?.url, url, `${id} is listed with its own URL`);
  if (title) assert.equal(entry.title, title, `${id} is listed with its own title`);
  assert.equal(
    (await evaluate(p, child)).error?.message,
    sealed ? PROTECTED : undefined,
    `${id} content`
  );
  const again = await p.send('Target.attachToTarget', { targetId: id, flatten: true });
  assert.equal(again.error, undefined, `${id} is attachable`);
}

test('positive: an iframe whose own URL is seven stays cut, unlisted and unattachable under an ordinary page', async (t) => {
  const { p, session } = await underPage(t);
  frame(p, 'seven', SEVEN, 'root');
  await guarded(p, 'seven', await attachUnder(p, 'seven', session), SEVEN);
  await mixedPage(p, session);
});

test('positive: an iframe whose own URL is the vault stays cut, unlisted and unattachable under an ordinary page', async (t) => {
  const { p, session } = await underPage(t);
  frame(p, 'vault', VAULT, 'root');
  await guarded(p, 'vault', await attachUnder(p, 'vault', session), VAULT);
  await mixedPage(p, session);
});

async function inProcess(p, session, inner) {
  assert.equal((await evaluate(p, session)).error, undefined, 'the ordinary page stays drivable');
  assert.ok(!cutInChrome(p, session), 'the ordinary page is not detached');
  const named = await p.send(
    'Page.createIsolatedWorld',
    { frameId: 'inner', worldName: 'probe' },
    session
  );
  assert.match(named.error?.message ?? '', REFUSED, 'a command naming the seven frame is refused');
  const shot = await p.send('Page.captureScreenshot', {}, session);
  assert.match(shot.error?.message ?? '', REFUSED, 'pixels of the page holding seven stay refused');
  const dom = await p.send('DOM.getDocument', { depth: -1, pierce: true }, session);
  assert.match(dom.error?.message ?? '', REFUSED, 'the DOM of the page holding seven is refused');
  const input = await p.send(
    'Input.dispatchMouseEvent',
    { type: 'mousePressed', x: 1, y: 1, button: 'left', clickCount: 1 },
    session
  );
  assert.match(
    input.error?.message ?? '',
    REFUSED,
    'input to the page holding seven stays refused'
  );
  p.emit({
    method: 'Runtime.executionContextCreated',
    sessionId: session,
    params: {
      context: {
        id: 77,
        uniqueId: 'inner-context',
        origin: protectedOrigin,
        name: '',
        auxData: { frameId: 'inner', isDefault: true, type: 'default' },
      },
    },
  });
  p.emit({
    method: 'Network.requestWillBeSent',
    sessionId: session,
    params: {
      requestId: 'inner-request',
      loaderId: 'inner-loader',
      frameId: 'inner',
      documentURL: inner,
      request: { url: `${protectedOrigin}/os/data`, method: 'GET', headers: {} },
      timestamp: 1,
      wallTime: 1,
      initiator: { type: 'other' },
      type: 'Fetch',
    },
  });
  p.emit({
    method: 'Network.responseReceived',
    sessionId: session,
    params: {
      requestId: 'inner-cdn',
      loaderId: 'inner-loader',
      frameId: 'inner',
      timestamp: 1,
      type: 'Script',
      response: {
        url: 'https://cdn.invalid/lib.js',
        status: 200,
        headers: {},
        mimeType: 'text/javascript',
      },
    },
  });
  assert.equal((await p.send('Page.enable', {}, session)).error, undefined);
  for (const frameId of ['root', 'inner'])
    p.emit({
      method: 'Page.lifecycleEvent',
      sessionId: session,
      params: { frameId, loaderId: `${frameId}-loader`, name: `${frameId}-ready`, timestamp: 1 },
    });
  p.emit({
    method: 'Page.lifecycleEvent',
    sessionId: session,
    params: { frameId: 'inner', loaderId: 'inner-loader', name: 'seven-ready', timestamp: 1 },
  });
  await settle();
  assert.ok(
    !p.delivered.some(({ params }) => params?.name === 'seven-ready'),
    'the seven frame lifecycle is withheld'
  );
  assert.ok(
    p.delivered.some(({ params }) => params?.name === 'root-ready'),
    'the ordinary page lifecycle is delivered'
  );
  assert.ok(!p.delivered.some(({ params }) => params?.name === 'inner-ready'));
  assert.ok(
    !p.delivered.some(({ params }) => params?.requestId === 'inner-cdn'),
    'what the seven frame loads is withheld'
  );
  assert.ok(
    !p.delivered.some(
      ({ method, params }) =>
        method === 'Runtime.executionContextCreated' && params?.context?.id === 77
    ),
    'the seven frame context is withheld'
  );
  assert.ok(
    !p.delivered.some(({ params }) => params?.requestId === 'inner-request'),
    'the seven frame network events are withheld'
  );
  const inContext = await p.send(
    'Runtime.evaluate',
    { expression: 'document.title', contextId: 77 },
    session
  );
  assert.match(inContext.error?.message ?? '', REFUSED, 'the seven frame context is refused');
  await mixedPage(p, session);
  const fresh = await p.send('Target.attachToTarget', { targetId: 'root', flatten: true });
  assert.equal(fresh.error, undefined, 'a second client can attach to the ordinary page');
  assert.equal((await evaluate(p, fresh.result.sessionId)).error, undefined);
  assert.equal(leaks(p, '/os/'), false, 'the seven frame address never reaches the client');
}

test('an ordinary page holding a seven frame in its own process stays drivable; only that frame and the page-scoped methods are refused', async (t) => {
  const p = setup(t);
  page(p, 'root', 'https://ordinary.invalid/page');
  const first = await p.send('Target.attachToTarget', { targetId: 'root', flatten: true });
  assert.equal(first.error, undefined);
  const session = first.result.sessionId;
  await settle();
  assert.equal((await evaluate(p, session)).error, undefined);
  p.targets.get('root').tree.childFrames = [{ frame: frameAt('inner', 'root', SEVEN) }];
  p.emit({
    method: 'Page.frameAttached',
    sessionId: session,
    params: { frameId: 'inner', parentFrameId: 'root' },
  });
  await settle();
  await inProcess(p, session, SEVEN);
});

test('an ordinary page whose child navigates to seven in its process stays drivable; the seven frame is refused', async (t) => {
  const { p, session } = await underPage(t);
  assert.equal((await evaluate(p, session)).error, undefined);
  p.targets.get('root').tree.childFrames = [{ frame: frameAt('inner', 'root', SEVEN) }];
  p.emit({
    method: 'Page.frameNavigated',
    sessionId: session,
    params: { frame: frameAt('inner', 'root', SEVEN), type: 'Navigation' },
  });
  await settle();
  await inProcess(p, session, SEVEN);
});

for (const [label, origin, refused] of [
  [
    'an opaque blank frame under a seven frame is ordinary: commands naming it are answered',
    'null',
    false,
  ],
  [
    'positive: a blank frame whose reported origin is seven is refused, whatever its URL',
    protectedOrigin,
    true,
  ],
])
  test(label, async (t) => {
    const { p, session } = await underPage(t);
    p.targets.get('root').tree.childFrames = [
      {
        frame: frameAt('inner', 'root', SEVEN),
        childFrames: [
          { frame: frameAt('blank', 'inner', 'about:blank', { securityOrigin: origin }) },
        ],
      },
    ];
    for (const frame of [
      frameAt('inner', 'root', SEVEN),
      frameAt('blank', 'inner', 'about:blank', { securityOrigin: origin }),
    ])
      p.emit({
        method: 'Page.frameNavigated',
        sessionId: session,
        params: { frame, type: 'Navigation' },
      });
    await settle();
    const named = await p.send(
      'Page.createIsolatedWorld',
      { frameId: 'blank', worldName: 'probe' },
      session
    );
    if (refused) assert.match(named.error?.message ?? '', REFUSED);
    else assert.equal(named.error, undefined, 'no parent walk decides an opaque frame');
    assert.equal((await evaluate(p, session)).error, undefined, 'the ordinary page stays drivable');
  });

test('positive: a shown ordinary iframe navigated to seven is cut and its commands refused', async (t) => {
  const { p, session } = await underPage(t);
  const entry = frame(p, 'moving', CROSS, 'root');
  const child = await attachUnder(p, 'moving', session);
  assert.equal((await evaluate(p, child)).error, undefined);
  entry.info.url = SEVEN;
  entry.tree.frame = frameAt('moving', 'root', SEVEN);
  p.emit({ method: 'Target.targetInfoChanged', params: { targetInfo: { ...entry.info } } });
  await settle();
  assert.match((await evaluate(p, child)).error?.message ?? '', REFUSED);
  assert.ok(cutInChrome(p, child), 'the navigated iframe is detached');
  assert.equal(await listed(p, 'moving'), undefined);
});

test('positive: a page navigated to the vault refuses its commands', async (t) => {
  const { p, session } = await underPage(t);
  const root = p.targets.get('root');
  root.info.url = VAULT;
  root.tree.frame = { ...root.tree.frame, url: VAULT, securityOrigin: originOf(VAULT) };
  p.emit({ method: 'Target.targetInfoChanged', params: { targetInfo: { ...root.info } } });
  await settle();
  assert.match((await evaluate(p, session)).error?.message ?? '', REFUSED);
  assert.equal(await listed(p, 'root'), undefined);
});

for (const [name, parent] of [
  ['seven', SEVEN],
  ['the vault', VAULT],
]) {
  test(`an ordinary iframe whose parent page is ${name} is ordinary: shown, listed, drivable, title visible`, async (t) => {
    const { p } = await underPage(t, parent);
    frame(p, 'cross', CROSS, 'root', {}, 'Cross title');
    const attached = await p.send('Target.attachToTarget', { targetId: 'cross', flatten: true });
    assert.equal(attached.error, undefined);
    const child = attached.result.sessionId;
    assert.equal((await evaluate(p, child)).error, undefined);
    assert.equal((await listed(p, 'cross'))?.title, 'Cross title');
    assert.equal(
      (await p.send('Target.getTargetInfo', { targetId: 'cross' })).result?.targetInfo.title,
      'Cross title'
    );
  });

  test(`an iframe whose own URL is seven under a ${name} page stays protected`, async (t) => {
    const { p } = await underPage(t, parent);
    frame(p, 'inner', SEVEN, 'root');
    const attached = await p.send('Target.attachToTarget', { targetId: 'inner', flatten: true });
    assert.match(attached.error?.message ?? '', REFUSED);
    assert.equal(await listed(p, 'inner'), undefined);
  });
}

test('an ordinary iframe nested in a seven iframe is ordinary', async (t) => {
  const { p, session } = await underPage(t);
  frame(p, 'seven', SEVEN, 'root');
  frame(p, 'nested', CROSS, 'seven', {}, 'Nested title');
  const child = await attachUnder(p, 'nested', session);
  await ordinary(p, 'nested', child, CROSS, 'Nested title');
});

test('an ordinary iframe whose parent target is unknown is judged by its own URL without waiting', async (t) => {
  const { p, session } = await underPage(t);
  frame(p, 'orphan', CROSS, 'nowhere', {}, 'Orphan title');
  const child = await attachUnder(p, 'orphan', session);
  await ordinary(p, 'orphan', child, CROSS, 'Orphan title');
  assert.equal((await p.send('DOM.getDocument', {}, child)).error, undefined);
  assert.equal((await p.send('Page.captureScreenshot', {}, child)).error, undefined);
});

test('an ordinary iframe whose parent page info is still unanswered is shown without waiting for it', async (t) => {
  const { p, session } = await underPage(t);
  p.hold(
    (message) => message.method === 'Target.getTargetInfo' && message.params?.targetId === 'root'
  );
  frame(p, 'cross', CROSS, 'root', {}, 'Cross title');
  const child = await attachUnder(p, 'cross', session);
  assert.ok(shownInfo(p, child), 'shown while the parent read is pending');
  assert.equal(shownInfo(p, child).title, 'Cross title');
});

test('host policy: an opaque sandboxed srcdoc under Seven is listed, attachable and readable', async (t) => {
  const { p } = await underPage(t, SEVEN);
  const child = frame(p, 'sprinkle', 'about:srcdoc', 'root', {
    securityOrigin: '://',
    sandboxFlags: ['scripts'],
  });
  assert.equal(
    p.inner().is.frame(child.tree.frame),
    false,
    'document classification uses its own fields'
  );
  assert.equal((await listed(p, 'sprinkle'))?.url, 'about:srcdoc');
  const info = await p.send('Target.getTargetInfo', { targetId: 'sprinkle' });
  assert.equal(info.result?.targetInfo.targetId, 'sprinkle');
  const attached = await p.send('Target.attachToTarget', { targetId: 'sprinkle', flatten: true });
  assert.equal(attached.error, undefined);
  assert.equal(
    (await evaluate(p, attached.result.sessionId)).result?.result?.value,
    'synthetic-content'
  );
  assert.equal(await listed(p, 'root'), undefined);
  assert.match(
    (await p.send('Target.attachToTarget', { targetId: 'root', flatten: true })).error?.message ??
      '',
    REFUSED
  );
});

test('host policy: an opaque srcdoc under Seven is listed, attachable and readable while the guard still awaits its own probe detach', async (t) => {
  const { p } = await underPage(t, SEVEN);
  frame(p, 'sprinkle', 'about:srcdoc', 'root', {
    securityOrigin: '://',
    sandboxFlags: ['scripts'],
  });
  const probeDetach = (m) => m.method === 'Target.detachFromTarget' && m.id >= 2 ** 30;
  p.hold(probeDetach);
  const listing = p.request('Target.getTargets', {});
  await settle();
  assert.ok(p.held.some(probeDetach), 'the guard detaches its own probe session');
  const list = p.delivered.find((m) => m.id === listing.id);
  assert.ok(list, 'the listing is answered before the probe detach is acknowledged');
  assert.equal(
    list.result.targetInfos.find((info) => info.targetId === 'sprinkle')?.url,
    'about:srcdoc'
  );
  assert.equal(list.result.targetInfos.some((info) => info.targetId === 'root'), false);
  const attach = p.request('Target.attachToTarget', { targetId: 'sprinkle', flatten: true });
  await settle();
  const attached = p.delivered.find((m) => m.id === attach.id);
  assert.equal(attached?.error, undefined);
  assert.ok(attached?.result?.sessionId, 'the client receives its own child session');
  const read = p.request(
    'Runtime.evaluate',
    { expression: 'document.title' },
    attached.result.sessionId
  );
  await settle();
  assert.equal(
    p.delivered.find((m) => m.id === read.id)?.result?.result?.value,
    'synthetic-content'
  );
  assert.match(
    (await p.send('Target.attachToTarget', { targetId: 'root', flatten: true })).error?.message ??
      '',
    REFUSED
  );
  const g = p.inner();
  assert.ok(g.pendingAttachments.size > 0, 'unacknowledged probes stay registered');
  p.hold(() => false);
  for (const detach of p.held.filter(probeDetach)) p.release(detach);
  await settle();
  assert.equal(g.pendingAttachments.size, 0);
  assert.equal(g.published.has(attached.result.sessionId), true);
  for (const session of p.sent.filter(probeDetach).map((m) => m.params.sessionId))
    assert.equal(g.published.has(session), false);
});

test('link: a verified opaque child attaches without an answer about its protected embedding page', {
  timeout: 5000,
}, async (t) => {
  const p = setup(t, { kind: 'link', version: '1.92.2' });
  p.distinctSessions();
  page(p, 'root', SEVEN);
  frame(p, 'child', 'about:srcdoc', 'root', { securityOrigin: 'null' });
  assert.equal((await listed(p, 'child'))?.url, 'about:srcdoc');
  assert.equal(
    (await p.send('Target.getTargetInfo', { targetId: 'child' })).result?.targetInfo.targetId,
    'child'
  );
  p.hold((m) => m.method === 'Target.getTargetInfo' && m.params?.targetId === 'root');
  const reply = await p.send('Target.attachToTarget', { targetId: 'child', flatten: true });
  assert.equal(reply.error, undefined);
  assert.ok(reply.result?.sessionId, 'the client received its own child session');
  assert.equal(
    (await evaluate(p, reply.result.sessionId)).result?.result?.value,
    'synthetic-content'
  );
});

for (const state of [
  'same document',
  'protected replacement',
  'different opaque loader',
  'navigation pending',
])
  test(`link: attaching an opaque child rechecks the guardian's current document: ${state}`, {
    timeout: 6000,
  }, async (t) => {
    const p = setup(t, { kind: 'link', version: '1.92.2' });
    p.distinctSessions();
    page(p, 'root', SEVEN);
    const child = frame(p, 'child', 'about:srcdoc', 'root', { securityOrigin: 'null' });
    assert.equal((await listed(p, 'child'))?.url, 'about:srcdoc');
    assert.equal(
      (await p.send('Target.getTargetInfo', { targetId: 'child' })).result?.targetInfo.targetId,
      'child'
    );
    const hold = (m) => m.method === 'Page.enable' && p.sessions.get(m.sessionId) === 'child';
    p.hold(hold);
    const attached = p.send('Target.attachToTarget', { targetId: 'child', flatten: true });
    await eventually(() =>
      assert.equal(p.held.filter(hold).length, 1, 'guardian Page.enable is pending')
    );
    const pending = p.held.find(hold);
    if (state === 'protected replacement')
      child.tree.frame = {
        ...child.tree.frame,
        loaderId: 'next-loader',
        securityOrigin: protectedOrigin,
      };
    p.emit({
      method: 'Page.frameNavigated',
      sessionId: pending.sessionId,
      params: { frame: { ...child.tree.frame } },
    });
    if (state === 'different opaque loader')
      child.tree.frame = { ...child.tree.frame, loaderId: 'next-loader' };
    if (state === 'navigation pending')
      p.emit({
        method: 'Page.frameStartedLoading',
        sessionId: pending.sessionId,
        params: { frameId: 'child' },
      });
    p.hold(() => false);
    p.release(pending);
    const reply = await attached;
    if (state !== 'same document') {
      assert.match(reply.error?.message ?? '', REFUSED);
      assert.equal(reply.result, undefined);
    } else {
      assert.equal(reply.error, undefined);
      assert.ok(reply.result?.sessionId, 'a caller session is published');
      assert.notEqual(
        reply.result.sessionId,
        pending.sessionId,
        'the caller is not given the guardian session'
      );
      assert.equal(
        (await evaluate(p, reply.result.sessionId)).result?.result?.value,
        'synthetic-content'
      );
    }
  });

for (const [what, change] of [
  ['list', 'none'],
  ['info', 'none'],
  ['info', 'document opened'],
  ['list', 'early detach notice'],
  ['list', 'no detach notice'],
  ['info', 'no subscription'],
  ['list', 'prompt without subscription'],
])
  test(`link: opaque child ${what} waits for its private release: ${change}`, {
    timeout: 5000,
  }, async (t) => {
    const p = setup(t, { kind: 'link', version: '1.92.2' });
    p.distinctSessions();
    page(p, 'root', SEVEN);
    frame(p, 'child', 'about:srcdoc', 'root', { securityOrigin: 'null' });
    const clock = Date.now.bind(Date);
    let delay = 0;
    t.mock.method(Date, 'now', () => clock() + delay);
    const releasing = (m) =>
      m.method === 'Target.detachFromTarget' && p.sessions.get(m.params.sessionId) === 'child';
    const noSubscription = change.endsWith('subscription');
    p.hold((m) => releasing(m) || (noSubscription && m.method === 'Page.enable'));
    const query =
      what === 'list'
        ? p.request('Target.getTargets')
        : p.request('Target.getTargetInfo', { targetId: 'child' });
    await eventually(() =>
      assert.equal(p.held.filter(releasing).length, 1, 'one private child release is pending')
    );
    const detach = p.held.find(releasing);
    const { sessionId } = detach.params;
    const notice = () =>
      p.emit({ method: 'Target.detachedFromTarget', params: { sessionId, targetId: 'child' } });
    if (change === 'early detach notice') notice();
    if (change !== 'prompt without subscription') delay = 8000;
    if (change === 'document opened')
      p.emit({
        method: 'Page.documentOpened',
        sessionId,
        params: { frame: p.targets.get('child').tree.frame },
      });
    if (change !== 'early detach notice' && change !== 'no detach notice') notice();
    assert.ok(
      !p.delivered.some(({ id }) => id === query.id),
      'metadata is not published on a detach notice alone'
    );
    p.hold(() => false);
    p.release(detach);
    const { result } = await query.answer;
    const child =
      what === 'list'
        ? result?.targetInfos.find((i) => i.targetId === 'child')
        : result?.targetInfo;
    const visible = change === 'none' || change === 'prompt without subscription';
    assert.equal(child?.url, visible ? 'about:srcdoc' : undefined);
    assert.equal(p.sessions.has(sessionId), false);
    assert.ok(
      !p.sent.some((m) => m.method === 'Fetch.enable'),
      'metadata alone does not arm a guardian'
    );
    if (noSubscription) p.release(p.held.find((m) => m.method === 'Page.enable'));
  });

for (const [inherited, listedParent] of [
  [false, true],
  [true, true],
  [false, false],
  [true, false],
])
  test(`link: an explicit srcdoc attach uses one private child session through setup: inherited=${inherited}${listedParent ? '' : ', parent not listed'}`, {
    timeout: 6000,
  }, async (t) => {
    const p = setup(
      t,
      { kind: 'link', version: '1.92.2' },
      (info) => listedParent || info.targetId !== 'root'
    );
    p.distinctSessions();
    page(p, 'root', SEVEN);
    const child = frame(p, 'child', 'about:srcdoc', 'root', { securityOrigin: 'null' });
    assert.equal((await listed(p, 'child'))?.url, 'about:srcdoc');
    assert.equal(
      (await p.send('Target.getTargetInfo', { targetId: 'child' })).result?.targetInfo.targetId,
      'child'
    );
    if (!listedParent)
      assert.ok((await p.send('Target.getTargetInfo', { targetId: 'root' })).error);
    if (inherited)
      child.tree.frame = {
        ...child.tree.frame,
        loaderId: 'replacement',
        securityOrigin: protectedOrigin,
      };
    let delay = 0;
    const clock = Date.now.bind(Date);
    t.mock.method(Date, 'now', () => clock() + delay);
    const start = p.sent.length;
    const release = (m) =>
      m.method === 'Target.detachFromTarget' && p.sessions.get(m.params?.sessionId) === 'child';
    p.hold(release);
    let answer;
    const attached = p
      .send('Target.attachToTarget', { targetId: 'child', flatten: true })
      .then((r) => {
        answer = r;
        return r;
      });
    await eventually(() =>
      assert.ok(
        answer || p.held.some(release),
        'waiting for the attach answer or a private child release'
      )
    );
    const held = p.held.find(release);
    p.hold(() => false);
    if (held) {
      delay = 8000;
      p.release(held);
    }
    const reply = await attached;
    const calls = p.sent.slice(start);
    const trees = calls.filter((m) => m.method === 'Page.getFrameTree');
    assert.equal(
      calls.filter((m) => m.method === 'Target.attachToTarget' && m.params?.targetId === 'child')
        .length,
      inherited ? 1 : 2,
      'only the private inspection and an admitted caller can attach'
    );
    assert.ok(trees.length, 'the child was read before deciding');
    if (inherited) {
      assert.equal(
        held?.params.sessionId,
        trees[0].sessionId,
        'the unconfirmed private session was released'
      );
      assert.match(reply.error?.message ?? '', REFUSED);
      assert.equal(reply.result, undefined);
      assert.ok(
        !calls.some((m) => m.method === 'Fetch.enable'),
        'no guardian was armed for the protected child'
      );
    } else {
      assert.equal(reply.error, undefined);
      assert.equal(held, undefined, 'no throwaway private child detach delays the attach');
      assert.equal(
        calls.find((m) => m.method === 'Fetch.enable')?.sessionId,
        trees[0].sessionId,
        'the verified private session became the guardian'
      );
      assert.ok(reply.result?.sessionId);
      assert.notEqual(reply.result.sessionId, trees[0].sessionId);
      assert.equal(
        (await evaluate(p, reply.result.sessionId)).result?.result?.value,
        'synthetic-content'
      );
    }
  });

test('link: failed guardian setup releases the opaque child inspection without issuing the caller attach', {
  timeout: 5000,
}, async (t) => {
  const p = setup(t, { kind: 'link', version: '1.92.2' });
  p.distinctSessions();
  page(p, 'root', SEVEN);
  frame(p, 'child', 'about:srcdoc', 'root', { securityOrigin: 'null' });
  assert.equal((await listed(p, 'child'))?.url, 'about:srcdoc');
  const start = p.sent.length;
  const arm = (m) => m.method === 'Fetch.enable' && p.sessions.get(m.sessionId) === 'child';
  p.hold(arm);
  const attached = p.send('Target.attachToTarget', { targetId: 'child', flatten: true });
  await eventually(() =>
    assert.equal(p.held.filter(arm).length, 1, 'one guardian Fetch.enable is pending')
  );
  const pending = p.held.find(arm);
  const before = p.sent.slice(start);
  const first = before.find((m) => m.method === 'Page.getFrameTree');
  p.hold(() => false);
  p.release(pending, { error: { code: -32000, message: 'fixture setup failed' } });
  const reply = await attached;
  assert.equal(first?.sessionId, pending.sessionId, 'the checked session ran guardian setup');
  assert.ok(reply.error);
  assert.equal(reply.result, undefined);
  assert.equal(
    p.clients(start).some((m) => m.method === 'Target.attachToTarget'),
    false
  );
  assert.equal(
    p.sent
      .slice(start)
      .filter(
        (m) => m.method === 'Target.detachFromTarget' && m.params?.sessionId === pending.sessionId
      ).length,
    1,
    'the private session was released once'
  );
  assert.equal(p.sessions.has(pending.sessionId), false);
});

test('link: an earlier opaque child cannot authorize attachment after the child inherits the protected origin', async (t) => {
  const p = setup(t, { kind: 'link', version: '1.92.2' });
  page(p, 'root', SEVEN);
  const child = frame(p, 'child', 'about:srcdoc', 'root', { securityOrigin: 'null' });
  assert.equal((await listed(p, 'child'))?.url, 'about:srcdoc');
  child.tree.frame = {
    ...child.tree.frame,
    loaderId: 'replacement',
    securityOrigin: protectedOrigin,
  };
  const reply = await p.send('Target.attachToTarget', { targetId: 'child', flatten: true });
  assert.match(reply.error?.message ?? '', REFUSED);
  assert.equal(reply.result, undefined);
});

for (const [missing, fields] of [
  ['security origin', { securityOrigin: undefined }],
  ['loader', { securityOrigin: 'null', loaderId: '' }],
  ['matching child frame', { securityOrigin: 'null', id: 'unrelated' }],
])
  test(`a srcdoc under Seven without a ${missing} is not listed`, async (t) => {
    const { p } = await underPage(t, SEVEN);
    frame(p, 'child', 'about:srcdoc', 'root', fields);
    assert.equal(await listed(p, 'child'), undefined);
  });

test('an attachment status update during an opaque origin check shares the child tree read', {
  timeout: 5000,
}, async (t) => {
  const { p } = await underPage(t, SEVEN);
  const child = frame(p, 'child', 'about:srcdoc', 'root', { securityOrigin: '' });
  const read = (m) => m.method === 'Page.getFrameTree' && p.sessions.get(m.sessionId) === 'child';
  p.hold(read);
  const entry = listed(p, 'child');
  await eventually(() =>
    assert.equal(p.held.filter(read).length, 1, 'one child tree read is outstanding')
  );
  child.info.attached = true;
  p.emit({ method: 'Target.targetInfoChanged', params: { targetInfo: { ...child.info } } });
  p.hold(() => false);
  p.release(p.held.find(read));
  assert.equal((await entry)?.url, 'about:srcdoc');
  await eventually(() =>
    assert.ok(
      p.delivered.some(
        ({ method, params }) =>
          method === 'Target.targetInfoChanged' && params?.targetInfo?.targetId === 'child'
      ),
      'the verified child is announced'
    )
  );
  assert.equal(p.sent.filter(read).length, 1, 'discovery did not start a second inspection');
});

test('host policy: an about:blank iframe with no protected opener or parent is ordinary', async (t) => {
  const { p, session } = await underPage(t);
  frame(p, 'blank', 'about:blank', 'root', {}, 'Blank title');
  await ordinary(p, 'blank', await attachUnder(p, 'blank', session), 'about:blank', 'Blank title');
});

test('host policy: an opaque sandboxed iframe with an unknown destination is ordinary', async (t) => {
  const { p, session } = await underPage(t);
  frame(
    p,
    'opaque',
    'about:srcdoc',
    'root',
    { securityOrigin: '://', sandboxFlags: ['scripts'] },
    'Opaque title'
  );
  await ordinary(
    p,
    'opaque',
    await attachUnder(p, 'opaque', session),
    'about:srcdoc',
    'Opaque title'
  );
});

test('host policy: an error iframe whose failed destination is unknown is ordinary', async (t) => {
  const { p, session } = await underPage(t);
  const url = 'chrome-error://chromewebdata/';
  frame(p, 'error', url, 'root', { securityOrigin: '://' }, 'Error title');
  await ordinary(p, 'error', await attachUnder(p, 'error', session), url, 'Error title');
});

test('host policy: an iframe on a lookalike of seven is ordinary', async (t) => {
  const { p, session } = await underPage(t);
  const url = 'https://protected.invalid.lookalike.invalid/os/';
  frame(p, 'other', url, 'root', {}, 'Other title');
  await ordinary(p, 'other', await attachUnder(p, 'other', session), url, 'Other title');
});

test('host policy: a lookalike outside the vault domain keeps its ordinary URL and title', async (t) => {
  const { p, session } = await underPage(t);
  const url = 'https://vault-sliccy.ai/unlock';
  frame(p, 'other', url, 'root', {}, 'Other title');
  await ordinary(p, 'other', await attachUnder(p, 'other', session), url, 'Other title');
});

test('host policy: any other host in the protected sliccy.ai domain stays protected', async (t) => {
  const { p, session } = await underPage(t);
  const url = 'https://unlisted.sliccy.ai/page';
  frame(p, 'other', url, 'root');
  await guarded(p, 'other', await attachUnder(p, 'other', session), url);
});

test('a sealed child is hidden as a target and only its failed origin is presented through the parent', async (t) => {
  const { p, session } = await underPage(t);
  const url = 'chrome-error://chromewebdata/';
  frame(
    p,
    'error',
    url,
    'root',
    { securityOrigin: '://', unreachableUrl: SEVEN },
    'Page unavailable'
  );
  const child = await attachUnder(p, 'error', session);
  await guarded(p, 'error', child, SEVEN);
  assert.equal((await evaluate(p, child)).error?.message, PROTECTED);
  assert.equal(leaks(p, SEVEN), false);
});

test('syntax rule: an iframe whose own URL cannot be parsed stays protected', async (t) => {
  const { p, session } = await underPage(t);
  frame(p, 'broken', 'https://[broken', 'root');
  const child = await attachUnder(p, 'broken', session);
  assert.equal(shownInfo(p, child), undefined);
  assert.equal(await listed(p, 'broken'), undefined);
});

async function navigated(p, session, id, parentId, url) {
  if (parentId) {
    p.emit({
      sessionId: session,
      method: 'Page.frameAttached',
      params: { frameId: id, parentFrameId: parentId },
    });
  }
  p.emit({
    sessionId: session,
    method: 'Page.frameNavigated',
    params: { frame: frameAt(id, parentId, url) },
  });
  await settle();
}

const owner = (p, session, frameId) => p.send('DOM.getFrameOwner', { frameId }, session);

test('positive: a command naming a recorded frame on seven is refused', async (t) => {
  const { p, session } = await underPage(t);
  await navigated(p, session, 'seven-frame', 'root', SEVEN);
  assert.match((await owner(p, session, 'seven-frame')).error?.message ?? '', REFUSED);
});

test('positive: a command naming a blank frame inside a recorded seven frame is refused', async (t) => {
  const { p, session } = await underPage(t);
  await navigated(p, session, 'seven-frame', 'root', SEVEN);
  await navigated(p, session, 'blank-frame', 'seven-frame', 'about:blank');
  assert.match((await owner(p, session, 'blank-frame')).error?.message ?? '', REFUSED);
});

test('a command naming a frame the guard never recorded is ordinary', async (t) => {
  const { p, session } = await underPage(t);
  assert.equal((await owner(p, session, 'never-seen')).error, undefined);
});

test('a command naming a blank frame whose parent the guard never recorded is ordinary', async (t) => {
  const { p, session } = await underPage(t);
  await navigated(p, session, 'blank-frame', 'never-seen', 'about:blank');
  assert.equal((await owner(p, session, 'blank-frame')).error, undefined);
});

test('an error iframe without a failed URL keeps its title, like an ordinary document', async (t) => {
  const { p, session } = await underPage(t);
  const url = 'chrome-error://chromewebdata/';
  frame(p, 'error', url, 'root', { securityOrigin: '://' }, 'protected.invalid').historyTitle =
    'protected.invalid';
  const child = await attachUnder(p, 'error', session);
  await ordinary(p, 'error', child, url, 'protected.invalid');
  const history = await p.send('Page.getNavigationHistory', {}, child);
  assert.equal(history.result?.entries[0].title, 'protected.invalid');
});

for (const unreachableUrl of ['https://[broken', 'blob:not-an-inner-url'])
  test(`an error iframe with unparseable failed URL ${unreachableUrl} is hidden as a sealed child`, async (t) => {
    const { p, session } = await underPage(t);
    const url = 'chrome-error://chromewebdata/';
    frame(p, 'error', url, 'root', { securityOrigin: '://', unreachableUrl });
    const child = await attachUnder(p, 'error', session);
    await guarded(p, 'error', child, unreachableUrl);
    assert.equal((await evaluate(p, child)).error?.message, PROTECTED);
  });

test('an error iframe whose title names an ordinary host keeps its title', async (t) => {
  const { p, session } = await underPage(t);
  const url = 'chrome-error://chromewebdata/';
  frame(p, 'error', url, 'root', { securityOrigin: '://' }, 'cross.invalid');
  await ordinary(p, 'error', await attachUnder(p, 'error', session), url, 'cross.invalid');
});

test('a command naming a blank frame with no recorded parent is ordinary', async (t) => {
  const { p, session } = await underPage(t);
  await navigated(p, session, 'lone-blank', undefined, 'about:blank');
  assert.equal((await owner(p, session, 'lone-blank')).error, undefined);
});

test('a committed ordinary page whose iframe never finishes loading attaches without waiting for that child', async (t) => {
  const p = setup(t);
  page(p, 'root', 'https://ordinary.invalid/page');
  p.targets.get('root').tree.childFrames = [
    { frame: frameAt('loading', 'root', '', { securityOrigin: '' }) },
  ];
  const started = Date.now();
  const attached = await p.send('Target.attachToTarget', { targetId: 'root', flatten: true });
  assert.equal(attached.error, undefined, JSON.stringify(attached));
  assert.equal((await evaluate(p, attached.result.sessionId)).error, undefined);
  assert.ok(Date.now() - started < 1500, `attached after ${Date.now() - started} ms`);
});

test('an ordinary popup whose opener is gone is judged by its own URL and attaches', async (t) => {
  const p = setup(t);
  page(p, 'gone-ordinary', 'https://ordinary.invalid/popup').info.openerId = 'gone-ordinary-opener';
  const attached = await p.send('Target.attachToTarget', {
    targetId: 'gone-ordinary',
    flatten: true,
  });
  assert.equal(attached.error, undefined, JSON.stringify(attached));
  assert.equal((await evaluate(p, attached.result.sessionId)).error, undefined);
});

test('positive: a seven popup whose opener is gone stays refused', async (t) => {
  const p = setup(t);
  page(p, 'gone-seven', SEVEN).info.openerId = 'gone-seven-opener';
  const attached = await p.send('Target.attachToTarget', { targetId: 'gone-seven', flatten: true });
  assert.match(attached.error?.message ?? '', REFUSED);
});

test('a blank popup whose opener is gone is ordinary', async (t) => {
  const p = setup(t);
  Object.assign(page(p, 'gone-blank', 'about:blank').info, {
    openerId: 'gone-blank-opener',
    canAccessOpener: true,
  });
  const attached = await p.send('Target.attachToTarget', { targetId: 'gone-blank', flatten: true });
  assert.equal(attached.error, undefined, JSON.stringify(attached));
});

test('the frame tree of an ordinary page shows its seven frame only as a bare placeholder and keeps the ordinary grandchild', async (t) => {
  const p = setup(t);
  page(p, 'root', 'https://ordinary.invalid/page');
  const first = await p.send('Target.attachToTarget', { targetId: 'root', flatten: true });
  const session = first.result.sessionId;
  await settle();
  const inner = frameAt('inner', 'root', `${SEVEN}secret-path?secret-query=1`, {
    name: 'secret-name',
    loaderId: 'secret-loader',
    urlFragment: '#secret-fragment',
    domainAndRegistry: 'sliccy.ai',
    mimeType: 'text/html',
    adFrameStatus: { adFrameType: 'none' },
  });
  p.targets.get('root').tree.childFrames = [
    {
      frame: inner,
      childFrames: [
        { frame: frameAt('leaf', 'inner', 'https://leaf.invalid/ordinary') },
        {
          frame: frameAt('blank', 'inner', 'about:blank', {
            securityOrigin: protectedOrigin,
            name: 'secret-inherited',
          }),
          childFrames: [
            {
              frame: frameAt('srcdoc', 'blank', 'about:srcdoc', {
                securityOrigin: protectedOrigin,
                name: 'secret-srcdoc',
              }),
            },
          ],
        },
        { frame: frameAt('vault', 'inner', VAULT, { name: 'secret-vault' }) },
      ],
    },
  ];
  p.emit({
    method: 'Page.frameAttached',
    sessionId: session,
    params: { frameId: 'inner', parentFrameId: 'root' },
  });
  await settle();
  const reply = await p.send('Page.getFrameTree', {}, session);
  assert.equal(reply.error, undefined, 'the ordinary page answers its frame tree');
  const [middle] = reply.result.frameTree.childFrames;
  assert.deepEqual(middle.frame, {
    id: 'inner',
    parentId: 'root',
    loaderId: '',
    domainAndRegistry: '',
    mimeType: 'text/html',
    url: 'chrome-error://chromewebdata/',
    securityOrigin: '://',
  });
  assert.equal(middle.childFrames[0].frame.url, 'https://leaf.invalid/ordinary');
  for (const hidden of [
    middle.childFrames[1],
    middle.childFrames[1].childFrames[0],
    middle.childFrames[2],
  ]) {
    assert.equal(hidden.frame.url, 'chrome-error://chromewebdata/');
    assert.equal(hidden.frame.securityOrigin, '://');
  }
  for (const secret of ['secret-', 'sliccy.ai', '/os/', 'adFrameStatus'])
    assert.equal(JSON.stringify(reply).includes(secret), false, secret);
});

for (const [origin, seven] of [
  [protectedOrigin, true],
  ['https://ordinary.invalid', false],
]) {
  test(`an about:blank page whose own document reports the ${seven ? 'seven' : 'ordinary'} origin is ${seven ? 'withheld from listing, description and events once that origin is seen' : 'listed and attachable'}`, async (t) => {
    const p = setup(t);
    const entry = page(p, 'blank', 'about:blank');
    entry.info.title = 'secret-blank-title';
    entry.tree.frame.securityOrigin = origin;
    const before = await listed(p, 'blank');
    assert.equal(before?.url, 'about:blank', 'before any evidence the blank page is ordinary');
    const attached = await p.send('Target.attachToTarget', { targetId: 'blank', flatten: true });
    await settle();
    const mark = p.delivered.length;
    const after = await listed(p, 'blank');
    const described = await p.send('Target.getTargetInfo', { targetId: 'blank' });
    p.emit({
      method: 'Target.targetInfoChanged',
      params: { targetInfo: { ...entry.info, title: 'secret-blank-title-2' } },
    });
    await settle();
    const again = await p.send('Target.attachToTarget', { targetId: 'blank', flatten: true });
    if (seven) {
      assert.match(attached.error?.message ?? '', REFUSED, 'its attach is refused');
      assert.equal(after, undefined, 'it is no longer listed');
      assert.match(described.error?.message ?? '', REFUSED, 'it is not described');
      assert.match(again.error?.message ?? '', REFUSED);
      assert.equal(
        JSON.stringify(p.delivered.slice(mark)).includes('secret-blank-title'),
        false,
        'its title never reaches the client after the evidence'
      );
      const replaced = 'https://ordinary.invalid/after';
      Object.assign(entry.info, { url: replaced, title: 'ordinary-after' });
      entry.tree.frame = {
        ...entry.tree.frame,
        loaderId: 'next-loader',
        url: replaced,
        securityOrigin: originOf(replaced),
      };
      p.emit({ method: 'Target.targetInfoChanged', params: { targetInfo: { ...entry.info } } });
      await settle();
      assert.equal(after, undefined);
      assert.equal(p.inner().navs.has('blank'), false);
      assert.ok(cutInChrome(p, 'guard-blank'));
      const later = await p.send('Target.attachToTarget', { targetId: 'blank', flatten: true });
      assert.equal(later.error, undefined, 'the replaced ordinary document attaches');
      assert.equal((await listed(p, 'blank'))?.url, replaced);
    } else {
      assert.equal(attached.error, undefined);
      assert.equal(after?.title, 'secret-blank-title');
      assert.equal(described.result?.targetInfo?.title, 'secret-blank-title');
      assert.equal(again.error, undefined);
      assert.ok(
        p.delivered.some(
          ({ method, params }) =>
            method === 'Target.targetInfoChanged' &&
            params?.targetInfo?.title === 'secret-blank-title-2'
        )
      );
    }
  });
}

for (const source of ['child tree', 'default world', 'content document'])
  test(`own document evidence from a ${source} protects a separately named target across provisional metadata`, async (t) => {
    const { p, session } = await underPage(t);
    const kid = frame(p, 'kid', 'about:srcdoc', 'root');
    kid.info.title = 'document label';
    assert.equal((await listed(p, 'kid')).title, kid.info.title);
    p.hold((m) => m.id < 2 ** 30 && m.method === 'Target.getTargetInfo');
    const pending = p.send('Target.getTargetInfo', { targetId: 'kid' });
    await settle();
    if (source === 'child tree') {
      p.targets.get('root').tree.childFrames = [
        { frame: { ...kid.tree.frame, securityOrigin: protectedOrigin } },
      ];
      await p.send('Page.getFrameTree', {}, session);
    } else if (source === 'content document') {
      p.inner().recordOwners('root', {
        nodeName: 'IFRAME',
        frameId: 'kid',
        contentDocument: { documentURL: SEVEN },
      });
    } else {
      p.emit({
        sessionId: session,
        method: 'Runtime.executionContextCreated',
        params: {
          context: {
            id: 12,
            origin: protectedOrigin,
            auxData: { frameId: 'kid', isDefault: true },
          },
        },
      });
    }
    p.hold(() => false);
    p.release(p.held[0]);
    assert.match((await pending).error?.message ?? '', REFUSED);
    kid.info.url = CROSS;
    const mark = p.delivered.length;
    p.emit({ method: 'Target.targetInfoChanged', params: { targetInfo: kid.info } });
    await settle();
    assert.equal(await listed(p, 'kid'), undefined);
    assert.match(
      (await p.send('Target.getTargetInfo', { targetId: 'kid' })).error?.message ?? '',
      REFUSED
    );
    assert.match(
      (await p.send('Target.attachToTarget', { targetId: 'kid', flatten: true })).error?.message ??
        '',
      REFUSED
    );
    p.emit({ method: 'Target.targetDestroyed', params: { targetId: 'kid' } });
    await settle();
    assert.equal(
      p.delivered
        .slice(mark)
        .some((m) => m.params?.targetInfo?.targetId === 'kid' || m.params?.targetId === 'kid'),
      false
    );
  });

for (const type of ['worker', 'shared_worker', 'service_worker'])
  test(`the reported global origin controls both ${type} target and metadata classification`, async (t) => {
    const p = setup(t);
    const { info } = p.target('subject', type, frameAt('subject', undefined, CROSS));
    const sessionId = await attachUnder(p, info.targetId);
    const verdicts = async () => [
      await p.inner().target(info.targetId),
      Boolean(p.inner().privateInfo(info)),
    ];
    const global = (origin, id) =>
      p.emit({
        method: 'Runtime.executionContextCreated',
        sessionId,
        params: { context: { id, origin, auxData: { isDefault: true } } },
      });
    global(originOf(CROSS), 1);
    await settle();
    assert.deepEqual(await verdicts(), [false, false]);
    assert.equal((await listed(p, info.targetId))?.type, type);
    global(protectedOrigin, 2);
    assert.deepEqual(await verdicts(), [true, true]);
    assert.equal(p.inner().privateInfo({ ...info, type: 'other' }), true);
    const mark = p.delivered.length;
    for (const method of ['Target.targetCreated', 'Target.targetInfoChanged'])
      p.emit({ method, params: { targetInfo: { ...info, title: 'changed label' } } });
    await settle();
    assert.equal(await listed(p, info.targetId), undefined);
    assert.equal(
      (await p.send('Target.getTargetInfo', { targetId: info.targetId })).error?.message,
      PROTECTED
    );
    assert.equal(
      p.delivered.slice(mark).some((m) => m.params?.targetInfo?.targetId === info.targetId),
      false
    );
    p.emit({ method: 'Target.targetDestroyed', params: { targetId: info.targetId } });
    await settle();
  });

for (const type of ['worker', 'shared_worker', 'service_worker'])
  test(`an ordinary ${type} title update with an unknown parent keeps the published session`, async (t) => {
    const p = setup(t);
    const { info } = p.target(
      'subject',
      type,
      frameAt('subject', undefined, CROSS),
      'unknown-parent'
    );
    const session = await attachUnder(p, 'subject');
    assert.equal(shownInfo(p, session)?.type, type);
    assert.equal((await evaluate(p, session)).result?.result.value, 'synthetic-content');
    info.title = 'new title';
    p.emit({ method: 'Target.targetInfoChanged', params: { targetInfo: info } });
    await settle();
    assert.equal(cutInChrome(p, session), false);
    assert.ok(
      p.delivered.some(
        (m) => m.method === 'Target.targetInfoChanged' && m.params.targetInfo.title === info.title
      )
    );
    assert.equal((await listed(p, 'subject'))?.title, info.title);
    assert.equal((await evaluate(p, session)).result?.result.value, 'synthetic-content');
  });

for (const restored of [false, true])
  test(`an ordinary debugger acknowledgement cannot outlive required child placement (${restored ? 'restored' : 'pending'})`, async (t) => {
    const p = protocol(t, (raw, own) =>
      guardProtected(raw, own, new Map(), { kind: 'link', version: '1.60.0' })
    );
    page(p, 'root', CROSS);
    const session = await p.attach('root');
    const kid = frame(p, 'kid', CROSS, 'root');
    p.sessions.set('placing-kid', 'kid');
    p.hold(
      (m) =>
        m.method === 'Debugger.enable' ||
        (m.sessionId === 'placing-kid' && m.method === 'Page.enable')
    );
    const { id, answer } = p.request('Debugger.enable', {}, session);
    await settle();
    const ack = p.held.find((m) => m.id === id);
    assert.ok(ack, 'the command passed the supported route and initial placement checks');
    p.emit({
      method: 'Target.attachedToTarget',
      sessionId: 'guard-root',
      params: { sessionId: 'placing-kid', targetInfo: kid.info },
    });
    await settle();
    const placement = p.held.find((m) => m.sessionId === 'placing-kid');
    assert.ok(placement);
    p.hold(() => false);
    if (restored) {
      p.release(placement);
      await settle();
      assert.equal(p.inner().debuggerLocked('root'), false);
    }
    p.release(ack);
    assert.equal((await answer).error?.message, PROTECTED);
    if (!restored) p.release(placement);
    await settle();
    assert.equal(p.delivered.filter((m) => m.id === id).length, 1);
    assert.equal((await p.send('DOM.getDocument', {}, session)).result?.root.nodeName, '#document');
  });

for (const privateRead of [false, true])
  test(`a late ${privateRead ? 'private' : 'client'} tree cannot restore a superseded loader or discard current sibling evidence`, async (t) => {
    const { p, session } = await underPage(t);
    const root = p.targets.get('root');
    const old = frameAt('kid', 'root', 'about:blank', { securityOrigin: protectedOrigin });
    const sibling = frameAt('sibling', 'root', 'about:blank');
    const other = frameAt('other', 'root', CROSS);
    root.tree.childFrames = [{ frame: old }, { frame: sibling }, { frame: other }];
    await p.send('Page.getFrameTree', {}, session);
    assert.equal(p.inner().ownOrigin('kid'), true);
    p.hold(
      (m) =>
        m.method === 'Page.getFrameTree' &&
        m.sessionId === session &&
        (privateRead || m.id < 2 ** 30)
    );
    const pending = privateRead
      ? p.inner().call('Page.getFrameTree', {}, session)
      : p.send('Page.getFrameTree', {}, session);
    await settle();
    assert.equal(p.held.length, 1);
    const late = structuredClone(root.tree);
    late.childFrames[1].frame.securityOrigin = protectedOrigin;
    const next = frameAt('kid', 'root', CROSS, { loaderId: 'new-document' });
    root.tree.childFrames[0].frame = next;
    late.childFrames[2].frame = {
      ...other,
      securityOrigin: protectedOrigin,
      loaderId: 'not-yet-observed',
    };
    root.tree.childFrames[2].frame = { ...other, loaderId: 'other-replacement' };
    for (const frame of [next, root.tree.childFrames[2].frame])
      p.emit({ method: 'Page.frameNavigated', sessionId: 'guard-root', params: { frame } });
    await settle();
    assert.equal(p.inner().ownOrigin('kid'), false);
    p.release(p.held[0], { result: { frameTree: late } });
    const result = await pending;
    assert.equal(p.inner().ownOrigin('kid'), false);
    assert.equal(p.inner().ownOrigin('sibling'), true);
    assert.equal(
      p.inner().ownOrigin('other'),
      true,
      'ambiguous positive evidence is not known to be obsolete'
    );
    assert.equal(result.error?.message, PROTECTED);
  });

for (const replaced of [true, false])
  test(`a list-only target with ${replaced ? 'a confirmed ordinary replacement admits' : 'only provisional ordinary metadata refuses'} its first attach`, async (t) => {
    const p = setup(t);
    const entry = page(p, 'subject', SEVEN);
    assert.equal(await listed(p, 'subject'), undefined);
    assert.equal(p.inner().navs.has('subject'), false);
    entry.info.url = CROSS;
    if (replaced)
      entry.tree.frame = frameAt('subject', undefined, CROSS, { loaderId: 'ordinary-document' });
    const reply = await p.send('Target.attachToTarget', { targetId: 'subject', flatten: true });
    assert.equal(reply.result?.sessionId, replaced ? 'client-subject' : undefined);
    assert.equal(reply.error?.message, replaced ? undefined : PROTECTED);
    assert.equal((await listed(p, 'subject'))?.url, replaced ? CROSS : undefined);
    assert.equal(p.inner().published.has('guard-subject'), false);
  });

for (const outcome of ['protected', 'error', 'timeout'])
  test(`a refused first attach releases its private check before answering (${outcome})`, async (t) => {
    const p = setup(t);
    p.distinctSessions();
    const entry = page(p, 'subject', SEVEN);
    assert.equal(await listed(p, 'subject'), undefined);
    const mark = p.sent.length;
    const g = p.inner();
    assert.equal(g.navs.has('subject'), false);
    entry.info.url = CROSS;
    t.mock.timers.enable({ apis: ['setTimeout'] });
    p.hold((m) => ['Page.getFrameTree', 'Target.detachFromTarget'].includes(m.method));
    const { id, answer } = p.request('Target.attachToTarget', {
      targetId: 'subject',
      flatten: true,
    });
    await settle();
    const read = p.held.find((m) => m.method === 'Page.getFrameTree');
    assert.ok(read);
    let resume;
    g.queue(
      '',
      () =>
        new Promise((resolve) => {
          resume = resolve;
        })
    );
    p.emit({
      method: 'Target.attachedToTarget',
      params: { sessionId: read.sessionId, targetInfo: entry.info },
    });
    if (outcome === 'timeout') t.mock.timers.tick(1001);
    else
      p.release(
        read,
        outcome === 'error' ? { error: { code: -32000, message: 'unavailable' } } : undefined
      );
    await settle();
    assert.deepEqual(
      p.sent
        .slice(mark)
        .filter((m) => m.sessionId === read.sessionId)
        .map((m) => m.method),
      ['Page.getFrameTree']
    );
    const detach = p.held.find(
      (m) => m.method === 'Target.detachFromTarget' && m.params.sessionId === read.sessionId
    );
    assert.ok(detach);
    assert.equal(
      p.delivered.some((m) => m.id === id),
      false
    );
    p.release(detach);
    assert.equal((await answer).error?.message, PROTECTED);
    assert.equal(g.pendingAttachments.size, 0);
    resume();
    await settle();
    assert.equal(g.sessions.has(read.sessionId), false);
    assert.equal(g.privateSessions.has(read.sessionId), false);
    assert.equal(g.navs.has('subject'), false);
    assert.equal(g.navSessions.has(read.sessionId), false);
    assert.equal(g.published.has(read.sessionId), false);
    assert.equal(
      p.clients().some((m) => m.method === 'Target.attachToTarget'),
      false
    );
    p.hold(() => false);
    if (outcome === 'timeout') {
      p.release(read, { result: { frameTree: { frame: frameAt('subject', undefined, CROSS) } } });
      await settle();
    }
    assert.equal(await listed(p, 'subject'), undefined);
  });

for (const failure of ['setup error', 'setup timeout', 'client attach error', 'protected again'])
  test(`an unsuccessful attach after replacement verification retires only its own guard (${failure})`, async (t) => {
    const { p, session } = await underPage(t);
    const entry = page(p, 'subject', SEVEN);
    assert.equal(await listed(p, 'subject'), undefined);
    entry.info.url = CROSS;
    entry.tree.frame = frameAt('subject', undefined, CROSS, { loaderId: 'ordinary' });
    const g = p.inner();
    const peer = g.navs.get('root');
    t.mock.timers.enable({ apis: ['setTimeout'] });
    p.hold((m) =>
      !failure.startsWith('setup')
        ? m.method === 'Target.attachToTarget' && m.id < 2 ** 30
        : m.method === 'Network.enable' && m.sessionId === 'guard-subject'
    );
    const { id, answer } = p.request('Target.attachToTarget', {
      targetId: 'subject',
      flatten: true,
    });
    await settle();
    assert.equal(p.held.length, 1);
    const nav = g.navs.get('subject');
    assert.ok(nav?.session);
    assert.ok(p.sent.some((m) => m.method === 'Fetch.enable' && m.sessionId === nav.session));
    p.hold((m) => m.method === 'Target.detachFromTarget' && m.params.sessionId === nav.session);
    if (failure === 'setup timeout') t.mock.timers.tick(10001);
    else if (failure === 'protected again') {
      entry.info.url = SEVEN;
      entry.tree.frame = frameAt('subject', undefined, SEVEN, { loaderId: 'protected-again' });
      p.release(p.held[0]);
    } else p.release(p.held[0], { error: { code: -32000, message: 'unavailable' } });
    await settle();
    const detach = p.held.find((m) => m.method === 'Target.detachFromTarget');
    assert.ok(detach);
    assert.equal(
      p.delivered.some((m) => m.id === id),
      false
    );
    p.release(detach);
    assert.ok((await answer).error);
    assert.equal(g.navs.has('subject'), false);
    assert.equal(g.navSessions.has(nav.session), false);
    assert.equal(g.placements.has(nav.session), false);
    assert.equal(g.autoAttachments.has(nav.session), false);
    assert.equal(g.navs.get('root'), peer);
    assert.equal((await evaluate(p, session)).result?.result.value, 'synthetic-content');
  });

test('one refused replacement attach does not retire the guard shared by a second attach', async (t) => {
  const p = setup(t);
  const entry = page(p, 'subject', SEVEN);
  assert.equal(await listed(p, 'subject'), undefined);
  entry.info.url = CROSS;
  entry.tree.frame = frameAt('subject', undefined, CROSS, { loaderId: 'verified' });
  p.hold((m) => m.method === 'Target.attachToTarget' && m.id < 2 ** 30);
  const attach = () => p.send('Target.attachToTarget', { targetId: 'subject', flatten: true });
  const first = attach();
  const second = attach();
  await settle();
  assert.equal(p.held.length, 2);
  const nav = p.inner().navs.get('subject');
  const sent = p.sent.length;
  p.release(p.held[0], { error: { code: -32000, message: 'first attach failed' } });
  assert.ok((await first).error);
  assert.equal(
    p.sent.slice(sent).some((m) => m.method === 'Target.detachFromTarget'),
    false
  );
  assert.equal(p.inner().navs.get('subject'), nav);
  p.release(p.held[0]);
  const session = (await second).result?.sessionId;
  assert.equal(session, 'client-subject');
  assert.equal((await evaluate(p, session)).result?.result.value, 'synthetic-content');
  assert.equal(nav.attachOwners, undefined);
});

for (const failure of ['attach timeout', 'detach error', 'missing guardian session'])
  test(`an unaccounted private replacement session closes its transport (${failure})`, async (t) => {
    const p = setup(t);
    const entry = page(p, 'subject', SEVEN);
    assert.equal(await listed(p, 'subject'), undefined);
    entry.info.url = CROSS;
    entry.tree.frame = frameAt('subject', undefined, CROSS, { loaderId: 'verified-replacement' });
    const g = p.inner();
    const peerSession = await p.attach(page(p, 'peer', CROSS).info.targetId);
    const didClose = Promise.withResolvers();
    const closed = t.mock.fn(didClose.resolve);
    g.guarded.onclose = closed;
    const close = t.mock.method(g.connection, 'close', () => {
      if (failure === 'detach error') g.connection.onclose('adapter echo');
    });
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const method =
      failure === 'attach timeout' ? 'Target.attachToTarget' : 'Target.detachFromTarget';
    p.hold(
      (m) =>
        m.method === 'Runtime.evaluate' ||
        (failure === 'missing guardian session'
          ? m.method === 'Target.attachToTarget' && g.navs.has('subject')
          : m.method === method)
    );
    const peer = p.request('Runtime.evaluate', { expression: '1' }, peerSession);
    const peerDone = Promise.race([peer.answer, didClose.promise.then(() => 'closed')]);
    p.request('Target.attachToTarget', { targetId: 'subject', flatten: true });
    await settle();
    const acquire = p.held.find((m) => m.method !== 'Runtime.evaluate');
    assert.ok(acquire);
    if (failure === 'attach timeout') t.mock.timers.tick(1001);
    else
      p.release(
        acquire,
        failure === 'missing guardian session'
          ? { result: {} }
          : { error: { code: -32000, message: 'detach failed' } }
      );
    await settle();
    assert.equal(
      closed.mock.callCount(),
      1,
      'fatal close reaches the client before any late adapter echo'
    );
    g.connection.onclose('late adapter close');
    await settle();
    assert.equal(closed.mock.callCount(), 1);
    assert.equal(g.callerIds.size, 0);
    assert.equal(await peerDone, 'closed');
    const mark = p.sent.length;
    p.request('Target.getTargets');
    assert.equal(p.sent.length, mark);
    assert.equal(close.mock.callCount(), 1);
    assert.equal(g.pendingAttachments.size, 0);
    assert.equal(g.privateSessions.size, 0);
    assert.equal(g.navs.size, 0);
  });

for (const failure of ['attach send', 'detach send', 'guardian attach send', 'Fetch.enable send'])
  test(`replacement setup accounts for a thrown transport send (${failure})`, async (t) => {
    const p = setup(t);
    const entry = page(p, 'subject', SEVEN);
    assert.equal(await listed(p, 'subject'), undefined);
    entry.info.url = CROSS;
    entry.tree.frame = frameAt('subject', undefined, CROSS, { loaderId: 'verified-replacement' });
    const g = p.inner();
    const close = t.mock.method(g.connection, 'close');
    const send = g.connection.send.bind(g.connection);
    let attaches = 0;
    t.mock.method(g.connection, 'send', (text) => {
      const { method } = JSON.parse(text);
      if (method === 'Target.attachToTarget') attaches++;
      if (
        (failure === 'attach send' && method === 'Target.attachToTarget') ||
        (failure === 'guardian attach send' &&
          attaches === 2 &&
          method === 'Target.attachToTarget') ||
        (failure === 'detach send' && method === 'Target.detachFromTarget') ||
        (failure === 'Fetch.enable send' && method === 'Fetch.enable')
      )
        throw new Error('send failed');
      send(text);
    });
    const closed = t.mock.fn();
    g.guarded.onclose = closed;
    const { id } = p.request('Target.attachToTarget', { targetId: 'subject', flatten: true });
    await eventually(() => {
      const reply = p.delivered.find((message) => message.id === id);
      if (failure === 'Fetch.enable send')
        assert.ok(reply?.error, JSON.stringify(reply ?? 'no attach reply'));
      else
        assert.equal(
          closed.mock.callCount(),
          1,
          failure + ': expected close; attach reply: ' + JSON.stringify(reply ?? null)
        );
    });
    await settle();
    assert.equal(close.mock.callCount(), failure === 'Fetch.enable send' ? 0 : 1);
    assert.equal(g.pendingAttachments.size, 0);
    assert.equal(g.navs.size, 0);
    assert.equal(g.internal.size, 0);
  });

test('loss of the debugger lease is checked at acknowledgement delivery', async (t) => {
  const p = protocol(t, (raw, own) =>
    guardProtected(raw, own, new Map(), { kind: 'link', version: '1.60.0' })
  );
  page(p, 'root', CROSS);
  const session = await p.attach('root');
  p.hold((m) => m.method === 'Debugger.enable');
  const ack = p.send('Debugger.enable', {}, session);
  await settle();
  p.inner().setDebuggerLease('root', 'revoked');
  p.release(p.held[0]);
  assert.equal((await ack).error?.message, PROTECTED);
});

test('a list-only target does not publish a session if its private verification fails', async (t) => {
  const p = setup(t);
  const entry = page(p, 'subject', SEVEN);
  assert.equal(await listed(p, 'subject'), undefined);
  entry.info.url = CROSS;
  p.hold((m) => m.method === 'Target.attachToTarget' && m.id >= 2 ** 30);
  const answer = p.send('Target.attachToTarget', { targetId: 'subject', flatten: true });
  await settle();
  p.release(p.held[0], { error: { code: -32000, message: 'unavailable' } });
  assert.equal((await answer).error?.message, PROTECTED);
  assert.equal(
    p.clients().some((m) => m.method === 'Target.attachToTarget'),
    false
  );
  p.hold(() => false);
  entry.tree.frame = frameAt('subject', undefined, CROSS, { loaderId: 'ordinary-retry' });
  assert.equal(await p.attach('subject'), 'client-subject');
});

for (const unreachableUrl of [undefined, SEVEN])
  test(`first attach judges the replacement error document by its own facts: ${unreachableUrl}`, async (t) => {
    const p = setup(t);
    const entry = page(p, 'subject', SEVEN);
    assert.equal(await listed(p, 'subject'), undefined);
    const url = 'chrome-error://chromewebdata/';
    entry.info.url = url;
    entry.tree.frame = frameAt('subject', undefined, url, {
      loaderId: 'new-error',
      securityOrigin: '://',
      unreachableUrl,
    });
    const session = await p.attach('subject');
    const tree = await p.send('Page.getFrameTree', {}, session);
    if (unreachableUrl) assertSealedTree(tree, entry.tree.frame, unreachableUrl);
    else assert.equal(tree.result.frameTree.frame.unreachableUrl, undefined);
    assert.equal(
      (await evaluate(p, session)).error?.message,
      unreachableUrl ? PROTECTED : undefined
    );
  });

test('first attach verifies an error iframe replacement without borrowing top-level history', async (t) => {
  const p = setup(t);
  page(p, 'parent', CROSS);
  const entry = frame(p, 'subject', SEVEN, 'parent');
  assert.equal(await listed(p, 'subject'), undefined);
  entry.info.url = 'chrome-error://chromewebdata/';
  entry.tree.frame = frameAt('subject', 'parent', entry.info.url, { loaderId: 'child-error' });
  const attach = p.send('Target.attachToTarget', { targetId: 'subject', flatten: true });
  assert.equal((await attach).result?.sessionId, 'client-subject');
  const firstDetach = p.sent.findIndex((m) => m.method === 'Target.detachFromTarget');
  assert.notEqual(firstDetach, -1);
  assert.deepEqual(
    p.sent
      .slice(0, firstDetach)
      .filter((m) => m.sessionId === 'guard-subject')
      .map((m) => m.method),
    ['Page.getFrameTree']
  );
});

for (const scenario of ['verified', 'destroyed', 'provisional', 'held opener'])
  test(`first attach checks the replacement HTTPS document with a missing opener (${scenario})`, async (t) => {
    const p = setup(t);
    const subject = `popup-${scenario}`;
    const entry = page(p, subject, SEVEN);
    assert.equal(await listed(p, subject), undefined);
    assert.equal(await p.inner().target(subject), true);
    const openerId = `absent-${scenario}`;
    if (scenario === 'destroyed') {
      page(p, openerId, SEVEN);
      assert.equal(await listed(p, openerId), undefined);
      p.targets.delete(openerId);
      p.emit({ method: 'Target.targetDestroyed', params: { targetId: openerId } });
      await settle();
      assert.equal(p.inner().targets.get(openerId).guarded, true);
      assert.equal(p.targets.has(openerId), false);
    }
    Object.assign(entry.info, { url: CROSS, openerId, canAccessOpener: false });
    if (scenario !== 'provisional')
      entry.tree.frame = frameAt(subject, undefined, CROSS, { loaderId: 'new-https' });
    if (scenario === 'held opener') hold(openerId);
    const mark = p.sent.length;
    const reply = await p.send('Target.attachToTarget', { targetId: subject, flatten: true });
    if (scenario === 'verified' || scenario === 'destroyed') {
      assert.equal(reply.result?.sessionId, `client-${subject}`);
      assert.equal(
        (await p.send('DOM.getDocument', {}, reply.result.sessionId)).result?.root.nodeName,
        '#document'
      );
    } else {
      assert.equal(reply.error?.message, scenario === 'held opener' ? SIGNIN_HELD : PROTECTED);
      assert.equal(p.inner().navs.has(subject), false);
      if (scenario === 'held opener')
        assert.equal(
          p.sent.slice(mark).some((m) => m.method === 'Target.attachToTarget'),
          false
        );
    }
  });

for (const phase of ['passive read', 'guardian setup', 'target destroyed'])
  test('a cancelled attach releases its private session: ' + phase, async (t) => {
    const { p, session } = await underPage(t);
    p.distinctSessions();
    const targetId = 'cancelled';
    const passive = phase === 'passive read';
    const entry = page(p, targetId, passive ? SEVEN : CROSS);
    if (passive) {
      assert.equal(await listed(p, targetId), undefined);
      entry.info.url = CROSS;
      entry.tree.frame = frameAt(targetId, undefined, CROSS, { loaderId: 'replacement' });
    }
    const g = p.inner();
    const step = passive ? 'Page.getFrameTree' : 'Network.enable';
    const mark = p.sent.length;
    p.hold((m) => m.method === step && m.sessionId?.startsWith('guard-cancelled'));
    const pending = p.request('Target.attachToTarget', { targetId, flatten: true }, session);
    await settle();
    const work = p.held[0];
    assert.equal(work?.method, step);
    p.hold((m) => m.method === 'Target.detachFromTarget' && m.params.sessionId === work.sessionId);
    if (phase === 'target destroyed')
      p.emit({ method: 'Target.targetDestroyed', params: { targetId } });
    else p.emit({ method: 'Target.detachedFromTarget', params: { sessionId: session } });
    await settle();
    const release = p.held.find((m) => m.method === 'Target.detachFromTarget');
    assert.ok(release);
    assert.equal(
      p.delivered.some((m) => m.id === pending.id),
      false
    );
    p.release(release);
    assert.ok((await pending.answer).error);
    p.release(work, passive ? { result: { frameTree: entry.tree } } : undefined);
    await settle();
    assert.equal(g.navs.has(targetId), false);
    assert.equal(g.attachments.size, 0);
    assert.equal(p.sessions.has(work.sessionId), false);
    assert.equal(
      p.sent
        .slice(mark)
        .filter((m) => m.method === 'Target.attachToTarget' && m.params.targetId === targetId)
        .length,
      1
    );
    assert.equal(
      p.sent.filter(
        (m) => m.method === 'Target.detachFromTarget' && m.params.sessionId === work.sessionId
      ).length,
      1
    );
  });

for (const outcome of ['timeout', 'malformed', 'send error'])
  test(
    'an unanswered or unaccounted public attach closes with its guardian: ' + outcome,
    async (t) => {
      const p = setup(t);
      const g = p.inner();
      page(p, 'unfinished', CROSS);
      const closed = Promise.withResolvers();
      g.guarded.onclose = closed.resolve;
      t.mock.timers.enable({ apis: ['setTimeout'] });
      const send = g.connection.send.bind(g.connection);
      t.mock.method(g.connection, 'send', (text) => {
        const m = JSON.parse(text);
        if (outcome === 'send error' && m.method === 'Target.attachToTarget' && m.id < 2 ** 30)
          throw new Error('attach send failed');
        return send(text);
      });
      p.hold((m) => m.method === 'Target.attachToTarget' && m.id < 2 ** 30);
      p.request('Target.attachToTarget', { targetId: 'unfinished', flatten: true });
      await settle();
      if (outcome !== 'send error') {
        assert.equal(p.held.length, 1);
        assert.ok(g.navs.get('unfinished').session);
        if (outcome === 'timeout') t.mock.timers.tick(10001);
        else p.release(p.held[0], { result: {} });
      }
      await closed.promise;
      assert.equal(g.navs.size, 0);
      assert.equal(g.pendingAttachments.size, 0);
    }
  );

for (const outcome of [
  'late session',
  'answer queued',
  'target destroyed',
  'definite refusal',
  'no reply',
  'malformed',
])
  test('a dispatched attach outlives its cancelled caller: ' + outcome, async (t) => {
    const { p, session } = await underPage(t);
    p.distinctSessions();
    const g = p.inner();
    page(p, 'pending-child', CROSS);
    const closed = t.mock.fn();
    g.guarded.onclose = closed;
    t.mock.timers.enable({ apis: ['setTimeout'] });
    p.hold((m) => m.method === 'Target.attachToTarget' && m.id < 2 ** 30);
    const pending = p.request(
      'Target.attachToTarget',
      { targetId: 'pending-child', flatten: true },
      session
    );
    await settle();
    const attach = p.held[0];
    assert.equal(attach?.id, pending.id);
    const queue = Promise.withResolvers();
    if (outcome === 'answer queued') {
      g.queue(session, () => queue.promise);
      p.release(attach);
    }
    if (outcome === 'target destroyed')
      p.emit({ method: 'Target.targetDestroyed', params: { targetId: 'pending-child' } });
    else if (outcome === 'definite refusal') g.cut(session);
    else p.emit({ method: 'Target.detachedFromTarget', params: { sessionId: session } });
    assert.ok((await pending.answer).error);
    assert.equal(g.navs.has('pending-child'), false);
    const key = JSON.stringify([session, pending.id]);
    assert.ok(g.wireAttaches.has(key));
    const duplicate = p.request('Page.enable', {}, session, pending.id);
    assert.equal((await duplicate.answer).error?.message, FAILED);
    const mark = p.delivered.length;
    if (outcome === 'no reply') t.mock.timers.tick(10001);
    else if (['late session', 'answer queued', 'target destroyed'].includes(outcome)) {
      p.hold((m) => m.method === 'Target.detachFromTarget');
      if (outcome === 'answer queued') queue.resolve();
      else p.release(attach);
      await settle();
      const detach = p.held[0];
      assert.equal(detach?.params.sessionId, 'client-pending-child');
      assert.ok(p.sessions.has(detach.params.sessionId));
      assert.ok(g.wireAttaches.has(key));
      p.release(detach);
    } else
      p.release(
        attach,
        outcome === 'malformed' ? { result: {} } : { error: { code: -1, message: 'gone' } }
      );
    await settle();
    assert.equal(closed.mock.callCount(), Number(['malformed', 'no reply'].includes(outcome)));
    assert.equal(p.delivered.length, mark);
    assert.equal(g.wireAttaches.size, 0);
    assert.equal(g.asked.size, 0);
    assert.equal(g.callerIds.size, 0);
    assert.equal(g.attachments.size, 0);
    assert.equal(p.sessions.has('client-pending-child'), false);
    assert.equal(g.sessions.has('client-pending-child'), false);
    assert.equal(g.published.has('client-pending-child'), false);
    if (outcome === 'target destroyed') {
      const reused = p.request('Page.enable', {}, session, pending.id);
      assert.equal((await reused.answer).error, undefined);
    }
  });

test('an inspected attach cancelled before publication loses its provisional admission', async (t) => {
  const { p, session } = await underPage(t);
  p.distinctSessions();
  const g = p.inner();
  const targetId = 'inspected-child';
  page(p, targetId, CROSS);
  const release = Promise.withResolvers();
  t.after(release.resolve);
  const watch = g.watch.bind(g);
  t.mock.method(g, 'watch', async (...args) => {
    const ok = await watch(...args);
    if (args[1] === targetId) await release.promise;
    return ok;
  });
  const pending = p.request('Target.attachToTarget', { targetId, flatten: true }, session);
  await settle();
  assert.ok(g.shown.has('client-inspected-child'));
  p.emit({ method: 'Target.detachedFromTarget', params: { sessionId: session } });
  assert.ok((await pending.answer).error);
  release.resolve();
  await settle();
  assert.equal(g.wireAttaches.size, 0);
  assert.equal(g.shown.has('client-inspected-child'), false);
  assert.equal(g.tabs.get(targetId)?.admitted, false);
  assert.equal(p.sessions.has('client-inspected-child'), false);
  assert.equal(g.published.has('client-inspected-child'), false);
});

test('removing a failed frame retires only its generation records', async (t) => {
  const { p, session } = await underPage(t);
  const g = p.inner();
  const frame = frameAt('kid', 'root', 'chrome-error://chromewebdata/', {
    loaderId: 'failed',
    unreachableUrl: SEVEN,
  });
  g.markErrorFrame(frame);
  g.supersede('kid', 'old');
  p.emit({
    method: 'Page.frameDetached',
    sessionId: session,
    params: { frameId: 'kid', reason: 'remove' },
  });
  assert.equal(g.errorUrlLoaders.has('kid'), false);
  assert.equal(g.replacedLoaders.has('kid'), false);
  assert.ok(g.navs.get('root').session);
});

test('losing the owned guardian during setup settles the watch and leaves renewal to its caller', async (t) => {
  const p = setup(t);
  page(p, 'lost', CROSS);
  const g = p.inner();
  p.hold((m) => m.method === 'Network.enable');
  const attach = p.send('Target.attachToTarget', { targetId: 'lost', flatten: true });
  await settle();
  const nav = g.navs.get('lost');
  const session = nav.session;
  g.sessions.set('other', { targetId: 'lost' });
  const verify = g.verifyGuardian('other', 'lost');
  p.emit({ method: 'Target.detachedFromTarget', params: { sessionId: session, targetId: 'lost' } });
  await settle();
  assert.equal(await verify, false);
  assert.equal(nav.detached, true);
  p.release(p.held[0]);
  assert.ok((await attach).error);
  assert.equal(g.navs.has('lost'), false);
  assert.equal(await g.reloadable(nav), false);
});

test('detaching an unpublished automatic session releases the guardian it alone requested', async (t) => {
  const p = setup(t);
  p.distinctSessions();
  page(p, 'auto-owner', CROSS);
  p.hold((m) => m.method === 'Network.enable');
  const auto = p.attached('auto-owner');
  await settle();
  const session = p.held[0]?.sessionId;
  assert.ok(session);
  assert.equal(p.inner().published.has(auto), false);
  p.hold((m) => m.method === 'Target.detachFromTarget' && m.params.sessionId === session);
  p.emit({ method: 'Target.detachedFromTarget', params: { sessionId: auto } });
  await settle();
  const ack = p.held.find((m) => m.method === 'Target.detachFromTarget');
  assert.ok(ack);
  p.release(ack);
  await settle();
  assert.equal(p.sessions.has(session), false);
  assert.equal(p.inner().navs.has('auto-owner'), false);
  assert.equal(p.inner().privateSessions.has(session), false);
});

test('a second inspection does not dispose of a failed guardian claimed by another attach', async (t) => {
  const p = setup(t);
  page(p, 'claimed', CROSS);
  await listed(p, 'claimed');
  const g = p.inner();
  const nav = g.touch('claimed');
  await nav.arming;
  p.sessions.set('second', 'claimed');
  g.sessions.set('second', { targetId: 'claimed' });
  nav.failed = true;
  nav.attachOwners = new Set([{}]);
  assert.equal(await g.inspect('second', 'claimed'), false);
  assert.equal(g.navs.get('claimed'), nav);
  delete nav.attachOwners;
  assert.equal(await g.inspect('second', 'claimed'), true);
  assert.notEqual(g.navs.get('claimed'), nav);
  assert.ok(cutInChrome(p, nav.session));
});

test('fatal adapter closure completes outstanding private reads as well as notifying the caller', async (t) => {
  const { p, session } = await underPage(t);
  const g = p.inner();
  p.hold((m) => m.method === 'Page.getFrameTree');
  const read = g.call('Page.getFrameTree', {}, session);
  assert.ok(g.internal.size > 0);
  const notice = t.mock.fn();
  g.guarded.onclose = notice;
  g.connection.onclose('disconnected');
  assert.ok((await read).error);
  g.connection.onclose('duplicate');
  assert.equal(notice.mock.callCount(), 1);
});

for (const mode of ['released', 'existing', 'moved', 'gone', 'acquire refused', 'precheck throws'])
  test(
    'an unanswered attach keeps reload evidence, not an unowned interceptor: ' + mode,
    async (t) => {
      const id = 'frozen-' + mode;
      const observed = setup(t);
      page(observed, id, CROSS);
      await observed.attach(id);
      const p = setup(t);
      p.distinctSessions();
      page(p, id, CROSS);
      await listed(p, id);
      const g = p.inner();
      t.mock.timers.enable({ apis: ['setTimeout'] });
      p.hold((m) => m.method === 'Page.enable');
      if (mode === 'existing') g.touch(id);
      const attach = p.send('Target.attachToTarget', { targetId: id, flatten: true });
      await settle();
      t.mock.timers.tick(10001);
      assert.ok((await attach).error);
      const old = 'guard-' + id;
      assert.equal(p.sessions.has(old), mode === 'existing');
      if (mode === 'moved')
        p.emit({
          method: 'Page.frameStartedNavigating',
          params: { frameId: id, url: CROSS },
          sessionId: 'observed',
        });
      p.hold(
        (m) =>
          (['gone', 'acquire refused'].includes(mode) && m.method === 'Target.attachToTarget') ||
          (mode === 'moved' && m.method === 'Target.detachFromTarget')
      );
      if (mode === 'precheck throws')
        t.mock.method(g, 'reloadRefusal', () => {
          throw new Error('unavailable');
        });
      const { id: reloadId, answer: reload } = p.request('Page.reload', { targetId: id });
      await settle();
      if (mode === 'gone') {
        assert.equal(p.held.at(-1)?.method, 'Target.attachToTarget');
        p.emit({ method: 'Target.targetDestroyed', params: { targetId: id } });
        p.release(p.held.at(-1));
      }
      if (mode === 'acquire refused')
        p.release(p.held.at(-1), { error: { code: -32000, message: 'attach unavailable' } });
      if (mode === 'moved') {
        const detach = p.held.at(-1);
        assert.equal(detach?.method, 'Target.detachFromTarget');
        assert.equal(
          p.delivered.some((message) => message.id === reloadId),
          false
        );
        p.release(detach);
      }
      const result = await reload;
      assert.equal(g.turnFlights.size, 0);
      const allowed = ['released', 'existing'].includes(mode);
      assert.equal(!result.error, allowed);
      const sent = p.sent.filter((m) => m.method === 'Page.reload');
      assert.equal(sent.length, allowed ? 1 : 0);
      if (allowed) {
        assert.equal(sent[0].params.loaderId, id + '-loader');
        assert.equal(sent[0].sessionId === old, mode === 'existing');
      }
      assert.equal(p.sessions.size, 0);
    }
  );

test('an unclaimed failed guardian is detached before a new attach uses its own guardian', async (t) => {
  const { p, session } = await underPage(t);
  p.distinctSessions();
  const id = 'renew';
  page(p, id, CROSS);
  await listed(p, id);
  const g = p.inner();
  p.hold((m) => m.method === 'Fetch.enable');
  const old = g.touch(id);
  await settle();
  p.release(p.held[0], { error: { code: -32000, message: 'temporary' } });
  await old.arming;
  p.hold((m) => m.method === 'Target.detachFromTarget');
  const attach = p.send('Target.attachToTarget', { targetId: id, flatten: true });
  await settle();
  assert.equal(p.held[0]?.params.sessionId, old.session);
  const second = p.send('Target.attachToTarget', { targetId: id, flatten: true }, session);
  await settle();
  assert.equal(
    p.sent.filter((m) => m.method === 'Target.attachToTarget' && m.params.targetId === id).length,
    1
  );
  p.release(p.held[0]);
  assert.ok((await attach).result.sessionId);
  assert.ok((await second).result.sessionId);
  assert.equal(p.sessions.has(old.session), false);
});

test('a missing private verifier cannot claim a dead caller session', async (t) => {
  const p = setup(t);
  const entry = page(p, 'verify', CROSS);
  const g = p.inner();
  g.learn(entry.info);
  assert.equal(await g.verifyGuardian('absent', 'verify'), false);
  assert.equal(p.sent.length, 0);
});

test('cancellation before either private acquisition sends no attach', async (t) => {
  const p = setup(t);
  page(p, 'early-cancel', CROSS);
  await listed(p, 'early-cancel');
  const g = p.inner();
  const owner = { message: {} };
  const mark = p.sent.length;
  const probe = g.withPrivate('early-cancel', owner, () => assert.fail('cancelled read'));
  g.finished.add(owner.message);
  assert.equal(await probe, null);
  const nav = g.touch('early-cancel');
  const release = g.releaseGuardian(nav);
  await release;
  await nav.arming;
  assert.equal(p.sent.length, mark);
  assert.equal(g.pendingAttachments.size, 0);
  assert.equal(await g.revive({ params: {} }), false);
});

test('an error document that itself reports a protected origin remains protected', async (t) => {
  const { p } = await underPage(t);
  const g = p.inner();
  const frame = frameAt('root', undefined, 'chrome-error://chromewebdata/', {
    securityOrigin: protectedOrigin,
    loaderId: 'first',
  });
  g.ownDocument('root', frame, true, true);
  assert.equal(g.ownOrigin('root'), true);
  const replacement = { ...frame, securityOrigin: '://', loaderId: 'next' };
  g.ownDocument('root', replacement, true, true);
  assert.equal(g.ownOrigin('root'), false);
});

test('unknown error history on a neutral first document is not protected failure evidence', async (t) => {
  const p = setup(t);
  page(p, 'neutral-error', 'chrome-error://chromewebdata/');
  p.hold((m) => {
    if (m.method !== 'Page.getNavigationHistory') return false;
    queueMicrotask(() => p.release(m, { error: { code: -32000, message: 'unavailable' } }));
    return true;
  });
  const session = await p.attach('neutral-error');
  p.hold(() => false);
  assert.equal((await p.send('DOM.getDocument', {}, session)).result?.root.nodeName, '#document');
});

test('a failed destination is redacted but does not become evidence against a replacement', async (t) => {
  const { p } = await underPage(t);
  const g = p.inner();
  const f = frameAt('root-frame', undefined, 'chrome-error://chromewebdata/', {
    securityOrigin: '://',
    loaderId: 'failed',
    unreachableUrl: SEVEN,
  });
  g.ownDocument('root', f, true, true);
  assert.equal(g.ownOrigin('root'), false);
  assert.equal(g.publicFrame(f).unreachableUrl, new URL(SEVEN).origin);
  const next = frameAt(f.id, undefined, CROSS, { loaderId: 'next' });
  g.ownDocument('root', next, true, true);
  assert.equal(g.ownOrigin('root'), false);
  assert.equal(g.observeDocuments('root', { frame: f }, g.documentVersion), false);
});

test('a worker global can be reported before its attachment is published', async (t) => {
  const p = setup(t);
  const { info } = p.target('early', 'worker', frameAt('early', undefined, CROSS));
  p.sessions.set('early-session', 'early');
  p.emit({
    method: 'Target.attachedToTarget',
    params: { sessionId: 'early-session', targetInfo: info },
  });
  p.emit({
    method: 'Runtime.executionContextCreated',
    sessionId: 'early-session',
    params: { context: { id: 1, origin: protectedOrigin } },
  });
  assert.equal(await p.inner().target('early'), true);
  assert.equal(p.inner().privateInfo(info), true);
  const guard = p.inner();
  const neutral = { ...info, targetId: 'unobserved' };
  assert.equal(
    await guard.judgeWorker('peer', { params: { sessionId: 'peer', targetInfo: neutral } }),
    false
  );
  assert.equal(guard.workerTurnedNow('peer'), false);
  const next = { params: { sessionId: 'next', targetInfo: info } };
  assert.equal(await guard.judgeWorker('next', next), true);
  assert.equal(guard.workerTurnedNow('next'), true);
  await settle();
  assert.equal(shownInfo(p, 'early-session'), undefined);
});

test('a different error loader does not inherit the failed destination of its predecessor', async (t) => {
  const { p, session } = await underPage(t);
  const root = p.targets.get('root');
  const commit = async (loaderId, extra) => {
    const child = frameAt('kid', 'root', 'chrome-error://chromewebdata/', { loaderId, ...extra });
    root.tree.childFrames = [{ frame: child }];
    p.emit({ method: 'Page.frameNavigated', sessionId: 'guard-root', params: { frame: child } });
    await settle();
    return p.send('DOM.getDocument', {}, session);
  };
  assert.equal((await commit('first', { unreachableUrl: SEVEN })).error?.message, PROTECTED);
  assert.equal((await commit('first')).error?.message, PROTECTED);
  assert.equal((await commit('second')).result?.root.nodeName, '#document');
});

test('an empty-URL child with its own ordinary tree attaches without a parent tree reply', async (t) => {
  const { p, session } = await underPage(t);
  const kid = frame(p, 'kid', CROSS, 'root');
  kid.info.url = '';
  p.hold((m) => m.method === 'Page.getFrameTree' && m.sessionId === session);
  const child = await attachUnder(p, 'kid', session);
  assert.ok(shownInfo(p, child), 'the independent child proof completed');
  assert.equal(p.held.length, 0);
});

test('a real protected URL gives way only to a proved ordinary replacement', async (t) => {
  const { p, session } = await underPage(t);
  const entry = p.targets.get('root');
  entry.info.url = SEVEN;
  entry.tree.frame = frameAt('root', undefined, SEVEN, { loaderId: 'protected-loader' });
  assert.equal(await listed(p, 'root'), undefined);
  assert.equal(await p.inner().target('root'), true);
  p.emit({
    method: 'Page.frameNavigated',
    sessionId: 'guard-root',
    params: { frame: entry.tree.frame },
  });
  p.emit({ method: 'Target.targetInfoChanged', params: { targetInfo: entry.info } });
  await settle();
  assert.ok(cutInChrome(p, session));
  assert.equal(await listed(p, 'root'), undefined);
  entry.info.url = CROSS;
  assert.equal(await listed(p, 'root'), undefined);
  entry.tree.frame = frameAt('root', undefined, CROSS, { loaderId: 'replacement-loader' });
  assert.equal((await listed(p, 'root'))?.url, CROSS);
  assert.match((await evaluate(p, session)).error?.message ?? '', REFUSED);
});

test('a protected local frame and a loading sibling do not bar ordinary root attachment', async (t) => {
  const p = setup(t);
  const root = page(p, 'root', CROSS);
  root.tree.childFrames = [
    { frame: frameAt('private', 'root', SEVEN) },
    { frame: frameAt('pending', 'root', '', { securityOrigin: '' }) },
  ];
  const session = await p.attach('root');
  assert.equal((await evaluate(p, session)).error, undefined);
  assert.match(
    (await p.send('Page.createIsolatedWorld', { frameId: 'private' }, session)).error?.message ??
      '',
    REFUSED
  );
});

test('an ordinary parent exposes metadata but not content from a child with a protected failed URL', async (t) => {
  const { p } = await underPage(t);
  const entry = frame(p, 'kid', CROSS, 'root');
  entry.tree.childFrames = [
    { frame: frameAt('failed', 'kid', 'chrome-error://chromewebdata/', { unreachableUrl: SEVEN }) },
  ];
  const session = await p.attach('kid');
  assert.equal(
    (await evaluate(p, session)).result?.result.value,
    'synthetic-content',
    'the parent reads its own document'
  );
  assert.equal(
    (await p.send('Page.createIsolatedWorld', { frameId: 'failed' }, session)).error?.message,
    PROTECTED
  );
  assert.equal((await p.send('DOM.getDocument', {}, session)).error?.message, PROTECTED);
  assert.equal((await p.send('Page.getNavigationHistory', {}, session)).error, undefined);
});

for (const relation of ['parentId', 'openerId', 'targetId'])
  test(`an explicit sign-in hold on worker ${relation} withholds the first by-id description`, async (t) => {
    const p = setup(t);
    const id = `worker-${relation}`;
    const entry = p.target(id, 'worker', frameAt(id, undefined, CROSS));
    const held = relation === 'targetId' ? id : `signin-${relation}`;
    entry.info[relation] = held;
    hold(held);
    assert.match(
      (await p.send('Target.getTargetInfo', { targetId: id })).error?.message ?? '',
      REFUSED
    );
    assert.equal(
      p.clients().some((m) => m.method === 'Target.getTargetInfo'),
      false
    );
  });

for (const method of [
  'Target.targetCreated',
  'Target.targetInfoChanged',
  'Target.attachedToTarget',
  'Target.detachedFromTarget',
  'Target.targetDestroyed',
])
  test(`publication does not expose a private outer on ${method}`, async (t) => {
    const { p, session } = await underPage(t);
    const mark = p.delivered.length;
    const guard = p.inner();
    const message = {
      method,
      sessionId: 'private-envelope',
      params: { targetId: 'root', sessionId: session, targetInfo: p.targets.get('root').info },
    };
    if (method === 'Target.detachedFromTarget') guard.cut(session, message.sessionId, false);
    else guard.deliver(message);
    assert.equal(JSON.stringify(p.delivered.slice(mark)).includes('private-envelope'), false);
    if (method === 'Target.detachedFromTarget')
      assert.ok(
        p.delivered.slice(mark).some((m) => m.method === method && m.params.sessionId === session)
      );
  });

test('a link remote owner requires child placement for debugger commands and events', async (t) => {
  const p = protocol(t, (raw, own) =>
    guardProtected(raw, own, new Map(), { kind: 'link', version: '1.60.0' })
  );
  const root = page(p, 'root', CROSS);
  root.dom = {
    nodeName: '#document',
    children: [{ nodeName: 'IFRAME', frameId: 'remote', attributes: ['src', CROSS] }],
  };
  const session = await p.attach('root');
  assert.equal((await p.send('DOM.getDocument', {}, session)).error, undefined);
  p.emit({
    sessionId: session,
    method: 'Page.frameNavigated',
    params: { frame: frameAt('remote', 'root', CROSS) },
  });
  await settle();
  assert.equal(p.inner().frames.get('remote'), CROSS);
  assert.equal((await p.send('Debugger.enable', {}, session)).error?.message, PROTECTED);
  assert.equal(
    p.clients().some((m) => m.method === 'Debugger.enable'),
    false
  );
  p.emit({ method: 'Debugger.scriptParsed', sessionId: session, params: { scriptId: 'sample' } });
  await settle();
  assert.equal(
    p.delivered.some((m) => m.method === 'Debugger.scriptParsed'),
    false
  );
});

test('a default-world location proof belongs to the root target even with a different frame id', async (t) => {
  const p = setup(t);
  const root = p.target('root', 'page', frameAt('frame-one', undefined, 'about:blank'));
  const session = await p.attach('root');
  await p.send('Runtime.enable', {}, session);
  p.hold((m) => m.method === 'Runtime.evaluate' && m.params?.contextId === 123);
  p.emit({
    method: 'Runtime.executionContextCreated',
    sessionId: session,
    params: {
      context: { id: 123, origin: '://', auxData: { isDefault: true, frameId: 'frame-one' } },
    },
  });
  await settle();
  p.release(p.held[0], { result: { result: { value: SEVEN } } });
  await settle();
  assert.equal(await listed(p, 'root'), undefined);
  root.tree.frame = frameAt('frame-two', undefined, 'about:blank', { securityOrigin: 'null' });
  assert.equal((await listed(p, 'root'))?.url, 'about:blank');
});

test('an explicitly attached worker stays bound to an actual sign-in hold after its metadata changes', async (t) => {
  const p = setup(t);
  const worker = p.target('bound-worker', 'worker', frameAt('bound-worker', undefined, CROSS));
  worker.info.parentId = 'original-signin';
  const session = await p.attach('bound-worker');
  worker.info.parentId = 'replacement-host';
  hold('original-signin');
  assert.match(
    (await p.send('Target.getTargetInfo', { targetId: 'bound-worker' })).error?.message ?? '',
    REFUSED
  );
  assert.match((await evaluate(p, session)).error?.message ?? '', REFUSED);
});

test('a sign-in hold acquired after inspection refuses the pending explicit attach reply', async (t) => {
  const p = setup(t);
  const id = 'newly-held-signin';
  page(p, id, CROSS);
  await p.attach(id);
  p.hold((m) => m.id < 2 ** 30 && m.method === 'Target.attachToTarget');
  const pending = p.send('Target.attachToTarget', { targetId: id, flatten: true });
  await settle();
  hold(id);
  p.release(p.held[0]);
  const reply = await pending;
  assert.match(reply.error?.message ?? '', REFUSED);
  assert.equal(reply.result, undefined);
});

test('an expired recovery admission without a new recovery proof cannot publish an attach reply', async (t) => {
  const { p, session } = await underPage(t);
  const was = {
    id: 701,
    method: 'Target.attachToTarget',
    params: { targetId: 'root', flatten: true },
  };
  p.inner().recoveries.set(was, { targetId: 'root', nav: {}, revision: {} });
  p.privateFailure(true);
  await p.inner().attachmentAnswer({ id: was.id, result: { sessionId: session } }, was);
  const reply = p.delivered.find((m) => m.id === was.id);
  assert.match(reply?.error?.message ?? '', REFUSED);
  assert.equal(reply.result, undefined);
});

async function historylessKid(t, kidTree, broken = { trees: 0 }) {
  const p = protocol(t, (raw, own) => {
    const listed = listing(raw, () => [...p.targets.values()]);
    const send = listed.send.bind(listed);
    listed.send = (text) => {
      const message = JSON.parse(text);
      const kid = p.targets.get(p.sessions.get(message.sessionId))?.info.type === 'iframe';
      const tree = message.method === 'Page.getFrameTree' && broken.trees > 0;
      if (!kid || (message.method !== 'Page.getNavigationHistory' && !tree)) return send(text);
      if (tree) broken.trees -= 1;
      queueMicrotask(() =>
        listed.onmessage(
          JSON.stringify({
            id: message.id,
            sessionId: message.sessionId,
            error: { code: -32000, message: 'No navigation history for a frame' },
          })
        )
      );
    };
    return guardProtected(listed, own);
  });
  page(p, 'root', 'https://ordinary.invalid/page');
  const kid = frame(p, 'kid', CROSS, 'root');
  const session = await p.attach('kid');
  kid.tree = kidTree(kid.tree.frame);
  await settle();
  return { p, session };
}

test('an attached cross-site iframe target without history whose own root moved onto seven without an event is refused', async (t) => {
  const { p, session } = await historylessKid(t, (root) => ({
    frame: { ...root, url: SEVEN, securityOrigin: protectedOrigin },
  }));
  const read = await evaluate(p, session);
  assert.match(read.error?.message ?? '', REFUSED, 'the moved iframe is refused');
  assert.equal(leaks(p, 'synthetic-content'), false);
});

test('an attached cross-site iframe target without history whose own process holds a seven frame stays drivable', async (t) => {
  const { p, session } = await historylessKid(t, (root) => ({
    frame: root,
    childFrames: [{ frame: frameAt('kid-seven', root.id, SEVEN) }],
  }));
  const read = await evaluate(p, session);
  assert.equal(read.error, undefined, 'the ordinary iframe target answers');
  assert.equal(read.result?.result?.value, 'synthetic-content');
});

test('a navigation of an attached cross-site iframe target whose tree read failed is forwarded once its own root reads ordinary', async (t) => {
  const broken = { trees: 0 };
  const { p, session } = await historylessKid(
    t,
    (root) => ({ frame: root, childFrames: [{ frame: frameAt('kid-seven', root.id, SEVEN) }] }),
    broken
  );
  broken.trees = 1;
  const since = p.sent.length;
  const moved = await p.send('Page.navigate', { url: 'https://cross.invalid/next' }, session);
  assert.equal(moved.error, undefined, 'the navigation is answered');
  assert.ok(
    p.sent.slice(since).some((message) => message.method === 'Page.navigate'),
    'the navigation reaches Chrome'
  );
});
