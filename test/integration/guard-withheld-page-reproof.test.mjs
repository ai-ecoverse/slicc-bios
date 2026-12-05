import assert from 'node:assert/strict';
import test from 'node:test';
import { RELAY } from '../../src/seed/adobe.js';
import { extensionConnection } from '../../src/seed/cdp.js';
import { guardProtected, PROTECTED } from '../../src/seed/guard.js';

const SEVEN = 'https://seven.invalid';
const ORDINARY = 'https://ordinary.invalid/doc?n=host';
const VAULT = 'https://vault.sliccy.ai/doc?n=frame';
const CALLBACK = `${RELAY}?code=withheld-code&state=withheld-state`;
const TABS = [{ type: 'page', exclude: true }, {}];
const BOUND = 10000;
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const origin = (url) => (URL.canParse(url) ? new URL(url).origin : '://');

function browser(pages) {
  const listeners = new Set();
  const sent = [];
  const owners = new Map();
  const broken = new Set();
  let count = 0;
  const emit = (event) => {
    for (const listener of listeners) listener(event);
  };
  const reported = (targetId) => {
    const page = pages[targetId];
    if (page.reveal) {
      page.reveal = false;
      page.navigating = true;
      return page.next;
    }
    return page.navigating ? '' : page.url;
  };
  const info = (targetId, url = pages[targetId].url) => ({
    targetId,
    type: 'page',
    title: url,
    url,
    attached: true,
    canAccessOpener: false,
    browserContextId: 'context',
  });
  const answers = {
    'Target.getTargets': () => ({
      targetInfos: Object.keys(pages).map((targetId) => info(targetId)),
    }),
    'Target.getTargetInfo': ({ targetId }, sessionId) => {
      const id = targetId ?? owners.get(sessionId);
      return { targetInfo: info(id, reported(id)) };
    },
    'Target.attachToTarget': ({ targetId }) => {
      if (!pages[targetId]) throw new Error('No target with given id found');
      count += 1;
      const sessionId = `${targetId}~${count}`;
      owners.set(sessionId, targetId);
      if (pages[targetId].racing) {
        pages[targetId].racing = false;
        pages[targetId].reveal = true;
        pages[targetId].session = sessionId;
      }
      if (pages[targetId].breaking) {
        pages[targetId].breaking = false;
        pages[targetId].session = sessionId;
        broken.add(sessionId);
      }
      return { sessionId };
    },
    'Target.detachFromTarget': ({ sessionId }) => {
      const targetId = owners.get(sessionId);
      owners.delete(sessionId);
      queueMicrotask(() =>
        emit({ method: 'Target.detachedFromTarget', params: { sessionId, targetId } })
      );
      return {};
    },
    'Page.getFrameTree': (_, sessionId) => {
      if (broken.has(sessionId)) throw new Error('No frame tree for this session');
      const targetId = owners.get(sessionId);
      if (pages[targetId].treeFailures > 0) {
        pages[targetId].treeFailures -= 1;
        throw new Error('the frame tree read failed once');
      }
      const url = pages[targetId].url;
      return {
        frameTree: {
          frame: {
            id: targetId,
            loaderId: pages[targetId].loader ?? 'loader-0',
            url,
            securityOrigin: origin(url),
            mimeType: 'text/html',
          },
        },
      };
    },
    'Page.getNavigationHistory': (_, sessionId) => ({
      currentIndex: 0,
      entries: [{ id: 0, url: pages[owners.get(sessionId)].url, title: '' }],
    }),
    'DOMSnapshot.captureSnapshot': () => ({ documents: [], strings: [] }),
    'Runtime.evaluate': () => ({ result: { type: 'string', value: 'framed' } }),
  };
  return {
    sent,
    owners,
    broken,
    emit,
    sessionsOf: (targetId) =>
      [...owners].filter(([, owner]) => owner === targetId).map(([sessionId]) => sessionId),
    destroy(targetId) {
      emit({ method: 'Target.targetDestroyed', params: { targetId } });
    },
    announce(targetId, url) {
      const page = pages[targetId];
      page.navigating = false;
      page.url = url;
      page.loader = `loader-${url}`;
      emit({ method: 'Target.targetInfoChanged', params: { targetInfo: info(targetId, url) } });
    },
    commit(targetId, url) {
      const page = pages[targetId];
      page.navigating = false;
      page.url = url;
      page.loader = `loader-${url}`;
      for (const sessionId of this.sessionsOf(targetId))
        emit({
          method: 'Page.frameNavigated',
          sessionId,
          params: {
            frame: {
              id: targetId,
              loaderId: page.loader,
              url,
              securityOrigin: origin(url),
              mimeType: 'text/html',
            },
            type: 'Navigation',
          },
        });
    },
    on(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    async send(method, params, sessionId) {
      sent.push({ method, params, sessionId, at: Date.now() });
      await Promise.resolve();
      return answers[method]?.(params ?? {}, sessionId) ?? {};
    },
  };
}

function client(t, pages) {
  const cdp = browser(pages);
  const transport = extensionConnection(cdp, 20);
  let guard;
  transport.captureGuard = (g) => {
    guard = g;
  };
  const guarded = guardProtected(transport, [SEVEN], new Map(), {
    kind: 'extension',
    version: '7.12.2',
  });
  t.after(() => {
    guarded.close?.();
    transport.close();
  });
  const got = [];
  guarded.onmessage = (text) => got.push({ ...JSON.parse(text), at: Date.now() });
  let id = 0;
  const send = async (method, params = {}, sessionId) => {
    id += 1;
    const mine = id;
    guarded.send(JSON.stringify({ id: mine, method, params, ...(sessionId ? { sessionId } : {}) }));
    for (let n = 0; n < 1200 && !got.some((message) => message.id === mine); n++) await pause(5);
    const answer = got.find((message) => message.id === mine);
    assert.ok(answer, `${method} got an answer through the guard`);
    return answer;
  };
  const until = async (check, ms, what) => {
    const deadline = Date.now() + ms;
    while (Date.now() < deadline) {
      const found = check();
      if (found) return found;
      await pause(10);
    }
    assert.fail(`${what} within ${ms} ms; the client got ${JSON.stringify(got).slice(0, 3000)}`);
  };
  const tab = (pageId) =>
    got.find(
      (message) =>
        message.method === 'Target.attachedToTarget' &&
        message.params.targetInfo.targetId === `tab-${pageId}`
    )?.params.sessionId;
  const page = (tabSession) =>
    got.find(
      (message) =>
        message.method === 'Target.attachedToTarget' &&
        message.sessionId === tabSession &&
        message.params.targetInfo.type === 'page'
    );
  const cut = (tabSession, pageId) =>
    got.some(
      (message) =>
        message.method === 'Target.detachedFromTarget' && message.params.sessionId === tabSession
    ) &&
    got.some(
      (message) =>
        message.method === 'Target.targetDestroyed' && message.params.targetId === `tab-${pageId}`
    );
  const open = async (pageId, race = true) => {
    await until(() => tab(pageId), 3000, `the client got the tab of ${pageId}`);
    if (race) pages[pageId].racing = true;
    else pages[pageId].breaking = true;
    const answer = await send(
      'Target.setAutoAttach',
      { autoAttach: true, waitForDebuggerOnStart: true, flatten: true, filter: [{}] },
      tab(pageId)
    );
    assert.equal(answer.error, undefined, JSON.stringify(answer));
    await until(
      () => (race ? pages[pageId].navigating : !pages[pageId].breaking),
      3000,
      `the page of ${pageId} was attached under its tab`
    );
    return tab(pageId);
  };
  const start = async () => {
    const answer = await send('Target.setAutoAttach', {
      autoAttach: true,
      waitForDebuggerOnStart: true,
      flatten: true,
      filter: TABS,
    });
    assert.equal(answer.error, undefined, JSON.stringify(answer));
  };
  const leaked = (...values) => values.filter((value) => JSON.stringify(got).includes(value));
  return { guard, cdp, got, send, until, tab, page, cut, open, start, leaked };
}

const racing = (...ids) =>
  Object.fromEntries(
    ids.map((id) => [id, { url: 'about:blank', next: ORDINARY, navigating: false }])
  );

test('a page auto-attached under its tab while its later reads say url "" is delivered at once as ordinary, and its evaluate is admitted after it commits to an ordinary URL', {
  timeout: 30000,
}, async (t) => {
  const pages = racing('host');
  const wire = client(t, pages);
  await wire.start();
  const tabSession = await wire.open('host');
  const attached = await wire.until(
    () => wire.page(tabSession),
    3000,
    'the page session was delivered under its tab before any commit'
  );
  wire.cdp.commit('host', ORDINARY);
  await pause(50);
  const evaluated = await wire.send(
    'Runtime.evaluate',
    { expression: "'framed'", returnByValue: true },
    attached.params.sessionId
  );
  assert.equal(evaluated.error, undefined, JSON.stringify(evaluated));
  assert.equal(evaluated.result.result.value, 'framed');
  assert.equal(wire.cut(tabSession, 'host'), false, 'the ordinary tab stays');
});

for (const [name, url, secrets] of [
  ['seven', `${SEVEN}/os/`, ['seven.invalid']],
  ['the vault', VAULT, ['vault.sliccy.ai']],
  ['the sign-in callback', CALLBACK, ['withheld-code', 'withheld-state', 'www.sliccy.ai']],
]) {
  test(`a page shown while its url is unknown that commits to ${name} is cut at once and never named`, {
    timeout: 30000,
  }, async (t) => {
    const pages = racing('host');
    const wire = client(t, pages);
    await wire.start();
    const tabSession = await wire.open('host');
    const shown = await wire.until(
      () => wire.page(tabSession),
      3000,
      'the page with an unknown url was shown as ordinary'
    );
    pages.host.next = url;
    const committed = Date.now();
    wire.cdp.commit('host', url);
    await wire.until(
      () => wire.cut(tabSession, 'host'),
      3000,
      'the tab was detached and destroyed after the protected commit'
    );
    const cutAt = wire.got.find(
      (message) =>
        message.method === 'Target.targetDestroyed' && message.params.targetId === 'tab-host'
    ).at;
    assert.ok(cutAt - committed < 3000, `cut ${cutAt - committed} ms after the commit`);
    await pause(200);
    const read = await wire.send(
      'Runtime.evaluate',
      { expression: "'framed'", returnByValue: true },
      shown.params.sessionId
    );
    assert.match(read.error?.message ?? '', /^slicc: refused:/);
    assert.deepEqual(wire.leaked(...secrets), []);
  });
}

test('a lost synthetic parent receipt does not authorize a replacement tab or leave a live protected page admitted', {
  timeout: 10000,
}, async (t) => {
  const pages = racing('original', 'unrelated');
  const w = client(t, pages);
  await w.start();
  const tab = await w.open('original');
  const parent = await w.open('unrelated');
  const child = (await w.until(() => w.page(tab), 3000, 'original child')).params.sessionId;
  const sibling = (await w.until(() => w.page(parent), 3000, 'independent child')).params.sessionId;
  const edge = w.guard.tabPages.get(tab);
  assert.equal(edge.session, child);
  w.guard.tabPages.set(tab, w.guard.tabPages.get(parent));
  const sent = w.cdp.sent.length;
  w.cdp.commit('original', SEVEN + '/fixture');
  const later = await w.send('Page.enable', {}, child);
  assert.ok(later.error);
  assert.ok(w.guard.blocked.has(child));
  assert.equal(
    w.cdp.sent.slice(sent).filter((m) => m.sessionId === child && m.method === 'Page.enable')
      .length,
    0
  );
  assert.ok(!w.cut(tab, 'original') && !w.cut(parent, 'unrelated'));
  assert.equal(w.guard.blocked.has(tab), false);
  assert.equal(w.guard.blocked.has(parent), false);
  assert.ok(
    !w.got.some(
      (m) => m.method === 'Target.detachedFromTarget' || m.method === 'Target.targetDestroyed'
    ),
    'no synthetic notice via an unproved parent'
  );
  assert.equal(
    w.cdp.sent.slice(sent).filter((m) => m.method === 'Target.detachFromTarget').length,
    0,
    'no dispatch on an unproved parent route'
  );
  assert.equal(w.cdp.owners.get(child), 'original');
  assert.equal(w.cdp.owners.get(sibling), 'unrelated');
  assert.equal((await w.send('Page.enable', {}, sibling)).error, undefined);
});

for (const outcome of ['success', 'failure'])
  test('a cut tab has one physical child detach: ' + outcome, { timeout: 10000 }, async (t) => {
    const pages = racing('old', 'other');
    const wire = client(t, pages);
    await wire.start();
    const tab = await wire.open('old'),
      other = await wire.open('other');
    const child = (await wire.until(() => wire.page(tab), 3000, 'initial ordinary page notice'))
      .params.sessionId;
    const sibling = (await wire.until(() => wire.page(other), 3000, 'other ordinary page notice'))
      .params.sessionId;
    const guard = wire.guard;
    const nav = guard.navs.get('old'),
      guardian = nav.session;
    assert.notEqual(guardian, child);
    assert.equal(guard.navSessions.get(guardian), nav);
    assert.equal(wire.cdp.owners.get(guardian), 'old');
    assert.equal(guard.tabPages.get(tab).session, child);
    const issued = guard.sessions.get(child).syntheticTab.receipt;
    assert.equal(typeof issued, 'function');
    const automatic = [];
    const send = guard.connection.send;
    guard.connection.send = (text, receipt) => {
      const m = JSON.parse(text);
      if (m.method === 'Target.detachFromTarget' && [child, tab].includes(m.params.sessionId))
        automatic.push([m.params.sessionId, receipt === issued]);
      return send(text, receipt);
    };
    const raw = wire.cdp.send.bind(wire.cdp),
      detaches = [],
      releases = Promise.withResolvers();
    let setup,
      finished = 0;
    wire.cdp.send = async (method, params, session) => {
      if (method === 'Target.detachFromTarget' && params.sessionId === child) {
        detaches.push(params.sessionId);
        await releases.promise;
        try {
          if (outcome === 'failure') throw new Error('fixture detach failed');
          return await raw(method, params, session);
        } finally {
          finished++;
        }
      }
      if (method === 'Network.enable' && session === child) {
        setup = Promise.withResolvers();
        await setup.promise;
      }
      return raw(method, params, session);
    };
    const pending = wire.send('Network.enable', {}, child);
    await wire.until(() => setup, 3000, 'ordinary child setup arrived');
    const before = wire.got.length,
      sent = wire.cdp.sent.length;
    const dispatched = [];
    const emit = wire.cdp.emit;
    const frames = outcome === 'failure' ? [guardian, child] : [child, guardian];
    pages.old.url = SEVEN + '/fixture';
    pages.old.navigating = false;
    pages.old.loader = 'commit-loader';
    for (const sessionId of [...frames, ...frames]) {
      dispatched.push(sessionId);
      emit({
        method: 'Page.frameNavigated',
        sessionId,
        params: {
          frame: {
            id: 'old',
            loaderId: 'commit-loader',
            url: pages.old.url,
            securityOrigin: SEVEN,
            mimeType: 'text/html',
          },
          type: 'Navigation',
        },
      });
    }
    assert.equal(dispatched.filter((s) => s === child).length, 2);
    assert.equal(dispatched.filter((s) => s === guardian).length, 2);
    await wire.until(() => wire.cut(tab, 'old'), 3000, 'original tab was withdrawn');
    const notices = () =>
      wire.got
        .slice(before)
        .filter(
          (m) => m.method === 'Target.detachedFromTarget' || m.method === 'Target.targetDestroyed'
        )
        .map(({ at, ...m }) => m);
    const presentBefore = wire.cdp.owners.get(child) === 'old';
    assert.equal(notices().length, 3);
    await wire.until(() => detaches.length > 0, 3000, 'first physical detach reached the fixture');
    assert.equal(finished, 0, 'no backend response has been released');
    assert.ok(guard.blocked.has(child) && guard.blocked.has(tab));
    const denied = await pending;
    setup.resolve();
    releases.resolve();
    await wire.until(() => finished > 0, 3000, 'the delayed physical detach settled');
    await wire.send('Target.getTargetInfo', {}, other);
    const next = await wire.send('Page.enable', {}, child);
    assert.equal(next.result, undefined);
    assert.match(next.error?.message ?? '', /^slicc: refused:/);
    const childSends = wire.cdp.sent
      .slice(sent)
      .filter((m) => m.method === 'Page.enable' && m.sessionId === child).length;
    const remains = wire.cdp.owners.get(child) === 'old';
    t.diagnostic(
      JSON.stringify({
        outcome,
        physicalSends: detaches.length,
        notices: notices().length,
        presentBefore,
        remains,
        pendingDenied: !!denied.error,
        laterDenied: !!next.error,
        laterSends: childSends,
      })
    );
    assert.deepEqual(notices(), [
      { method: 'Target.detachedFromTarget', params: { sessionId: child }, sessionId: tab },
      { method: 'Target.detachedFromTarget', params: { sessionId: tab } },
      { method: 'Target.targetDestroyed', params: { targetId: 'tab-old' } },
    ]);
    assert.equal(denied.result, undefined);
    assert.ok(denied.error);
    assert.ok(next.error);
    assert.equal(childSends, 0);
    assert.ok(presentBefore);
    assert.equal(remains, outcome === 'failure');
    assert.equal(finished, 1);
    assert.equal(
      wire.cdp.owners.get(guardian),
      'old',
      'only the original public child is the detach subject'
    );
    assert.equal(wire.cdp.owners.get(sibling), 'other');
    assert.ok(!wire.cut(other, 'other'));
    assert.equal((await wire.send('Page.enable', {}, sibling)).error, undefined);
    assert.equal(
      wire.got.filter((m) => m.id === denied.id && m.sessionId === child).length,
      1,
      'pending setup received no later success'
    );
    assert.ok(!wire.cdp.sent.some((m) => m.method === 'Target.closeTarget'));
    assert.deepEqual(automatic, [
      [child, true],
      [tab, true],
    ]);
    assert.equal(detaches.length, 1);
  });

test('a matching tab and page name without the adapter receipt cannot dispatch automatic cleanup', {
  timeout: 10000,
}, async (t) => {
  const wire = client(t, racing('host'));
  const adapter = wire.guard.connection;
  const deliver = adapter.onmessage;
  adapter.onmessage = (text, inventory) => deliver(text, inventory);
  await wire.start();
  const tab = await wire.open('host');
  const child = (await wire.until(() => wire.page(tab), 3000, 'the published ordinary page')).params
    .sessionId;
  const before = wire.cdp.sent.length;
  wire.cdp.commit('host', SEVEN + '/fixture');
  const setup = await wire.send('Page.enable', {}, child);
  assert.ok(setup.error);
  assert.ok(wire.guard.blocked.has(child));
  assert.equal(wire.guard.blocked.has(tab), false);
  assert.equal(wire.cut(tab, 'host'), false);
  assert.equal(wire.cdp.owners.get(child), 'host');
  assert.ok(!wire.cdp.sent.slice(before).some((m) => m.method === 'Target.detachFromTarget'));
});

test('a sealed error commit on the original tab child stays recoverable without a physical detach', {
  timeout: 10000,
}, async (t) => {
  const pages = racing('old');
  const wire = client(t, pages);
  await wire.start();
  const tab = await wire.open('old');
  const child = (await wire.until(() => wire.page(tab), 3000, 'ordinary child was shown')).params
    .sessionId;
  const failed = SEVEN + '/fixture-failure',
    frame = {
      id: 'old',
      loaderId: 'failed-loader',
      url: 'chrome-error://chromewebdata/',
      securityOrigin: '://',
      unreachableUrl: failed,
    };
  const send = wire.cdp.send.bind(wire.cdp);
  let sealed = true;
  wire.cdp.send = (method, params, sessionId) =>
    sealed && method === 'Page.getFrameTree' && wire.cdp.owners.get(sessionId) === 'old'
      ? Promise.resolve({ frameTree: { frame } })
      : send(method, params, sessionId);
  pages.old.url = frame.url;
  pages.old.loader = frame.loaderId;
  pages.old.navigating = false;
  for (const sessionId of wire.cdp.sessionsOf('old'))
    wire.cdp.emit({
      method: 'Page.frameNavigated',
      sessionId,
      params: { frame, type: 'Navigation' },
    });
  const tree = await wire.send('Page.getFrameTree', {}, child);
  assert.equal(tree.error, undefined);
  assert.deepEqual(tree.result, {
    frameTree: {
      frame: {
        id: 'old',
        loaderId: 'failed-loader',
        url: SEVEN,
        unreachableUrl: SEVEN,
        securityOrigin: '',
      },
    },
  });
  assert.equal(wire.cut(tab, 'old'), false);
  assert.equal(wire.cdp.owners.get(child), 'old');
  sealed = false;
  wire.cdp.commit('old', ORDINARY);
  assert.equal((await wire.send('Page.enable', {}, child)).error, undefined);
});

test('a page whose reads say url "" and that never commits is delivered as ordinary and not cut at the bound', {
  timeout: 40000,
}, async (t) => {
  const pages = racing('host');
  const wire = client(t, pages);
  await wire.start();
  const tabSession = await wire.open('host');
  const attached = await wire.until(
    () => wire.page(tabSession),
    3000,
    'the page with an unknown url was delivered'
  );
  await pause(BOUND + 1000);
  assert.equal(wire.cut(tabSession, 'host'), false, 'the tab is not cut at the bound');
  const evaluated = await wire.send(
    'Runtime.evaluate',
    { expression: "'framed'", returnByValue: true },
    attached.params.sessionId
  );
  assert.equal(evaluated.error, undefined, JSON.stringify(evaluated));
});

test('a page session shown while its url is unknown that detaches is not read again after its later commit', {
  timeout: 30000,
}, async (t) => {
  const pages = racing('host');
  const wire = client(t, pages);
  await wire.start();
  const tabSession = await wire.open('host');
  const withheld = pages.host.session;
  assert.ok(withheld, 'the auto-attached page session exists');
  await wire.until(() => wire.page(tabSession), 3000, 'the page session was shown');
  await wire.cdp.send('Target.detachFromTarget', { sessionId: withheld });
  await pause(100);
  const mark = wire.cdp.sent.length;
  wire.cdp.commit('host', ORDINARY);
  await pause(1500);
  assert.deepEqual(
    wire.cdp.sent.slice(mark).filter((call) => call.sessionId === withheld),
    [],
    'no command went to the detached session'
  );
});

test('two pages in the same race are both delivered as ordinary: the committed one answers, the other is not cut at the bound', {
  timeout: 40000,
}, async (t) => {
  const pages = racing('first', 'second');
  const wire = client(t, pages);
  await wire.start();
  const first = await wire.open('first');
  const second = await wire.open('second');
  wire.cdp.commit('first', ORDINARY);
  const attached = await wire.until(
    () => wire.page(first),
    3000,
    'the first page was delivered after its ordinary commit'
  );
  const evaluated = await wire.send(
    'Runtime.evaluate',
    { expression: "'framed'", returnByValue: true },
    attached.params.sessionId
  );
  assert.equal(evaluated.error, undefined, JSON.stringify(evaluated));
  await wire.until(() => wire.page(second), 3000, 'the second page was delivered');
  await pause(BOUND + 1000);
  assert.equal(wire.cut(second, 'second'), false, 'the second tab stays');
  assert.equal(wire.cut(first, 'first'), false, 'the first tab stays');
});

test('a page whose later reads say url "" is delivered when only Target.targetInfoChanged announces its ordinary URL', {
  timeout: 30000,
}, async (t) => {
  const pages = racing('host');
  const wire = client(t, pages);
  await wire.start();
  const tabSession = await wire.open('host');
  wire.cdp.announce('host', ORDINARY);
  const attached = await wire.until(
    () => wire.page(tabSession),
    3000,
    'the page session was delivered after targetInfoChanged named its ordinary URL'
  );
  assert.equal(attached.params.targetInfo.url, ORDINARY);
});

test('a content read on a shown session is proved through that session while another session of the same page keeps failing its tree read', {
  timeout: 40000,
}, async (t) => {
  const pages = { host: { url: ORDINARY, navigating: false } };
  const wire = client(t, pages);
  await wire.start();
  const tabSession = await wire.open('host', false);
  await pause(300);
  assert.equal(wire.page(tabSession), undefined, 'the session whose tree read fails is withheld');
  const explicit = await wire.send('Target.attachToTarget', { targetId: 'host', flatten: true });
  assert.equal(explicit.error, undefined, JSON.stringify(explicit));
  const evaluated = await wire.send(
    'Runtime.evaluate',
    { expression: "'framed'", returnByValue: true },
    explicit.result.sessionId
  );
  assert.equal(evaluated.error, undefined, JSON.stringify(evaluated));
  assert.equal(evaluated.result.result.value, 'framed');
  wire.cdp.broken.add(explicit.result.sessionId);
  const unproved = await wire.send(
    'Runtime.evaluate',
    { expression: "'framed'", returnByValue: true },
    explicit.result.sessionId
  );
  assert.equal(unproved.error?.message, PROTECTED, 'no session of the page proves it any more');
  await wire.until(
    () => wire.cut(tabSession, 'host'),
    BOUND + 5000,
    'the undecided session was cut with its tab at the bound'
  );
  assert.equal(wire.page(tabSession), undefined, 'the failing session was never shown');
  assert.ok(
    !wire.got.some(
      (message) => message.method === 'Target.targetDestroyed' && message.params.targetId === 'host'
    ),
    'the page the client still holds is not announced destroyed'
  );
});

test('a withheld page whose frameNavigated and targetInfoChanged arrive together is shown once', {
  timeout: 30000,
}, async (t) => {
  const pages = racing('host');
  const wire = client(t, pages);
  await wire.start();
  const tabSession = await wire.open('host');
  wire.cdp.commit('host', ORDINARY);
  wire.cdp.announce('host', ORDINARY);
  await wire.until(() => wire.page(tabSession), 3000, 'the page session was delivered');
  await pause(500);
  const shown = wire.got.filter(
    (message) =>
      message.method === 'Target.attachedToTarget' &&
      message.sessionId === tabSession &&
      message.params.targetInfo.type === 'page'
  );
  assert.equal(shown.length, 1, `the page was shown ${shown.length} times`);
});

test('a page shown while its url is unknown whose target is destroyed is announced destroyed and never shown again', {
  timeout: 30000,
}, async (t) => {
  const pages = racing('host');
  const wire = client(t, pages);
  await wire.start();
  const tabSession = await wire.open('host');
  await wire.until(() => wire.page(tabSession), 3000, 'the page session was shown');
  wire.cdp.destroy('host');
  await wire.until(
    () =>
      wire.got.some(
        (message) =>
          message.method === 'Target.targetDestroyed' && message.params.targetId === 'host'
      ),
    3000,
    'the client heard the page go'
  );
  wire.cdp.commit('host', ORDINARY);
  await pause(300);
  const shown = wire.got.filter(
    (message) =>
      message.method === 'Target.attachedToTarget' &&
      message.sessionId === tabSession &&
      message.params.targetInfo.type === 'page'
  );
  assert.equal(shown.length, 1, `the page was shown ${shown.length} times`);
});

test('a page whose frame tree read fails once after it committed is delivered at once and answers its evaluate', {
  timeout: 30000,
}, async (t) => {
  const pages = racing('host');
  const wire = client(t, pages);
  await wire.start();
  const tabSession = await wire.open('host');
  pages.host.treeFailures = 1;
  const committed = Date.now();
  wire.cdp.commit('host', ORDINARY);
  const attached = await wire.until(
    () => wire.page(tabSession),
    3000,
    'the page session was delivered after one failed re-proof'
  );
  assert.ok(attached.at - committed < 3000);
  const evaluated = await wire.send(
    'Runtime.evaluate',
    { expression: "'framed'", returnByValue: true },
    attached.params.sessionId
  );
  assert.equal(evaluated.error, undefined, JSON.stringify(evaluated));
});
