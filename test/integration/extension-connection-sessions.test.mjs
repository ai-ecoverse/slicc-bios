import assert from 'node:assert/strict';
import { AsyncLocalStorage } from 'node:async_hooks';
import { registerHooks } from 'node:module';
import { test } from 'node:test';
import { extensionConnection as stockConnection } from '../../src/seed/cdp.js';
import { guardProtected, PROTECTED } from '../../src/seed/guard.js';

const SEED = new URL('../../src/seed/', import.meta.url);
const FIRST = 'https://ordinary.invalid/first';
const NEXT = 'https://ordinary.invalid/next';
const EVERY = 200;
const PAGES = {
  autoAttach: true,
  waitForDebuggerOnStart: false,
  flatten: true,
  filter: [{ type: 'page' }],
};

const MUTANTS = {
  'seen-kept': [['      seen.delete(targetId);\n', '']],
  'parent-untracked': [
    [
      '    if (tracked && detach) sessions.delete(event.params?.sessionId);',
      '    if (tracked && detach) sessions.delete(event.sessionId);',
    ],
  ],
  'announce-detached': [['    if (!pages.announced(sessionId, read)) return undefined;\n', '']],
  'flat-kept': [['    live: (sessionId) => !ended.has(sessionId),', '    live: () => true,']],
  'descendants-kept': [
    [
      `    for (const [child, parent] of parentOf)
      if (parent === sessionId) {
        parentOf.delete(child);
        end(child, gone);
      }
`,
      '',
    ],
  ],
  'dead-replayed': [
    [
      `            if (attachment.dead.has(result.sessionId)) {
              deliver({ ...envelope, error: { code: -32000, message: PROTECTED } });
              return;
            }
            admit(attachment, result.sessionId);`,
      '            admit(attachment, result.sessionId);',
    ],
  ],
  'reply-detach-kept': [
    ['            attached(params.sessionId, -1);\n            retire(params.sessionId);\n', ''],
  ],
  'reuse-unchecked': [
    ['      return Boolean(targetId && known && known !== targetId);', '      return false;'],
  ],
  'tab-child-announced': [['  if (pages.abandon(sessionId)) return null;\n', '']],
  'tab-child-kept': [
    ['      parents.delete(child);\n      attached(child, -1);', '      attached(child, -1);'],
  ],
  'synthetic-dead-announced': [['    if (attempt.dead.has(sessionId)) return undefined;\n', '']],
  'synthetic-dead-targetless': [
    [
      '    if (!targetId || attempt.targetId === targetId) attempt.dead.add(sessionId);',
      '    if (!targetId) attempt.dead.add(sessionId);',
    ],
  ],
  'tab-enable-doubled': [
    ['        tab.attaching ??= attachPage(', '        tab.attaching = attachPage('],
  ],
  'mismatched-metadata': [
    [
      '        targetInfo: { ...(read ?? info), attached: true },',
      '        targetInfo: { ...(fresh ?? info), attached: true },',
    ],
  ],
  'tab-descendants-kept': [
    ['  attached(sessionId, -1);\n  ended(sessionId);\n', '  attached(sessionId, -1);\n'],
  ],
  'drop-descendants-kept': [['      ended(child);', '      if (child !== tab.page) ended(child);']],
  'announcing-descendants-kept': [
    [
      '      attached(sessionId, -1);\n      ended(sessionId);\n      if (!announcing',
      '      attached(sessionId, -1);\n      if (!announcing',
    ],
  ],
  'release-descendants-kept': [
    ['      ended(child);', '      if (child === tab.page) ended(child);'],
  ],
  'listed-only': [['    if (read) pages.listed(read);\n', '']],
  'tab-attach-unowned': [['    if (closed() || !owned()) {', '    if (closed()) {']],
  'tab-read-unowned': [['    if (!owned()) return undefined;\n', '']],
  'page-not-recorded': [['    if (tab) tab.page = sessionId;\n', '']],
  'detach-published-only': [
    [
      'if (child !== tab.closing && child !== tab.detach?.session)',
      'if (child === tab.page && child !== tab.closing && child !== tab.detach?.session)',
    ],
  ],
  'id-only-alive': [
    [
      '    if (entry.events.delete(sessionId) || !targetId || entry.targetId === targetId)',
      '    if (entry.events.delete(sessionId) || (targetId && entry.targetId === targetId))',
    ],
  ],
  'dead-returned': [
    [
      `            if (attachment.dead.has(result.sessionId)) {
              deliver({ ...envelope, error: { code: -32000, message: PROTECTED } });
              return;
            }
            admit(attachment, result.sessionId);`,
      '            if (!attachment.dead.has(result.sessionId)) admit(attachment, result.sessionId);',
    ],
  ],
  'stale-delivered': [
    ["    if (event.method === 'Target.detachedFromTarget' && !detach) return;\n", ''],
  ],
  'descendant-counts-kept': [
    [
      '    for (const descendant of lines.detached(sessionId).slice(1)) sessions.delete(descendant);',
      '    lines.detached(sessionId);',
    ],
  ],
  'refused-stale-url': [
    [
      "      if (info && refused.has(info.targetId)) refused.set(info.targetId, info.url ?? '');\n",
      '',
    ],
  ],
};

registerHooks({
  load(url, context, next) {
    const mutant = URL.parse(url)?.searchParams.get('mutant');
    const loaded = next(url, context);
    if (!mutant || !MUTANTS[mutant] || !url.split('?')[0].endsWith('/cdp.js')) return loaded;
    let source = String(loaded.source);
    for (const [from, to] of MUTANTS[mutant]) {
      assert.ok(source.includes(from), `mutant ${mutant}: patch site missing`);
      source = source.replace(from, to);
    }
    return { ...loaded, source };
  },
});

const loadConnection = async (mutant) =>
  mutant
    ? (await import(`${new URL('cdp.js', SEED).href}?mutant=${mutant}`)).extensionConnection
    : stockConnection;

const WAIT_MS = 5000;

function observeClient(client, sent, received, held) {
  const checks = new Set();
  const changed = () => {
    for (const check of checks) check();
  };
  const recent = (messages) =>
    messages
      .slice(-5)
      .map(({ id, method, sessionId, params }) => [
        method ?? id,
        sessionId,
        params?.targetId ?? params?.sessionId,
      ]);
  const waitFor = (wanted, read) =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        checks.delete(check);
        const saw = { sent: recent(sent), received: recent(received), held: held.length };
        reject(new Error(`Waited ${WAIT_MS} ms for ${wanted}; saw ${JSON.stringify(saw)}`));
      }, WAIT_MS);
      function check() {
        const value = read();
        if (!value) return;
        clearTimeout(timer);
        checks.delete(check);
        resolve(value);
      }
      checks.add(check);
      check();
    });
  client.onmessage = (text) => {
    received.push(JSON.parse(text));
    changed();
  };
  let next = 0;
  const start = (method, params = {}, sessionId, retirement) => {
    const id = ++next;
    client.send(JSON.stringify({ id, method, params, sessionId }), retirement);
    return () =>
      waitFor(`${method} reply #${id} on ${sessionId ?? 'root'}`, () =>
        received.find((message) => message.id === id)
      );
  };
  return { changed, waitFor, start, request: (...args) => start(...args)() };
}

function extension(t, connect) {
  const listeners = new Set();
  const sent = [];
  const held = [];
  const delivered = [];
  const targets = new Map([
    ['page-1', { targetId: 'page-1', type: 'page', url: FIRST, title: '' }],
  ]);
  let hold = () => false;
  let reuse;
  let fresh;
  let detachFailure, onIdentity;
  const physicalPages = new Map();
  let announced;
  let sessions = 0;
  const answer = (method, params) => {
    if (method === 'Target.detachFromTarget' && detachFailure) throw detachFailure;
    if (method === 'Target.attachToTarget') {
      const sessionId = reuse ?? 'session-' + ++sessions;
      physicalPages.set(sessionId, { target: params.targetId });
      return { sessionId };
    }
    if (method === 'Target.getTargetInfo') {
      const targetInfo = { ...targets.get(params.targetId), ...(fresh ?? {}) };
      if (onIdentity) {
        const { targetId } = targetInfo;
        Object.defineProperty(targetInfo, 'targetId', {
          enumerable: true,
          get() {
            const fn = onIdentity;
            onIdentity = undefined;
            fn?.();
            return targetId;
          },
        });
      }
      return { targetInfo };
    }
    if (method === 'Target.getTargets')
      return { targetInfos: [...targets.values()].map((info) => ({ ...info })) };
    return {};
  };
  const cdp = {
    on(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    send(method, params = {}, sessionId) {
      sent.push({ method, params, sessionId });
      const subject = method === 'Target.detachFromTarget' && physicalPages.get(params.sessionId);
      const reply = () => {
        const result = answer(method, params);
        if (subject && physicalPages.get(params.sessionId) === subject)
          physicalPages.delete(params.sessionId);
        return result;
      };
      if (hold({ method, params, sessionId }))
        return new Promise((resolve) => {
          held.push({ method, resume: () => resolve(Promise.resolve().then(reply)) });
          observed.changed();
        });
      observed.changed();
      return Promise.resolve().then(reply);
    },
  };
  const transport = connect(cdp, EVERY);
  const observed = observeClient(transport, sent, delivered, held);
  const receive = transport.onmessage;
  const pageReceipts = new Map();
  transport.onmessage = (text, _inventory, receipt) => {
    receive(text);
    const message = delivered.at(-1);
    if (receipt) pageReceipts.set(message.params.sessionId, receipt);
    if (message.method === 'Target.attachedToTarget') announced?.(message);
  };
  t.after(() => transport.close());
  return {
    targets,
    sent,
    held,
    delivered,
    close: () => transport.close(),
    physical: (session) => physicalPages.get(session),
    receipt: (session) => pageReceipts.get(session),
    emit(event) {
      if (
        event.method === 'Target.detachedFromTarget' &&
        (!event.params.targetId ||
          physicalPages.get(event.params.sessionId)?.target === event.params.targetId)
      )
        physicalPages.delete(event.params.sessionId);
      for (const listener of listeners) listener(event);
    },
    hold(fn) {
      hold = fn;
    },
    reuse(id) {
      reuse = id;
    },
    failDetach(error) {
      detachFailure = error;
    },
    readingIdentity(fn) {
      onIdentity = fn;
    },
    fresh(info) {
      fresh = info;
    },
    release() {
      hold = () => false;
      for (const entry of held.splice(0)) entry.resume();
    },
    onAnnouncement(fn) {
      announced = fn;
    },
    ...observed,
    waitHeld: (method) =>
      observed.waitFor('held ' + method, () => held.some((entry) => entry.method === method)),
    attaches: () =>
      delivered
        .filter((message) => message.method === 'Target.attachedToTarget')
        .map((message) => message.params.sessionId),
  };
}

async function refresh(t, fake, config = PAGES) {
  const count = () => fake.sent.filter(({ method }) => method === 'Target.getTargets').length;
  const before = count();
  t.mock.timers.tick(EVERY);
  await fake.waitFor('the next interval Target.getTargets request', () => count() > before);
  await fake.request('Target.setAutoAttach', config);
}

const CASES = {
  'a released page is attached again once it commits a new document': async (t, connect) => {
    t.mock.timers.enable({ apis: ['setInterval'] });
    const fake = extension(t, connect);
    await fake.request('Target.setAutoAttach', PAGES);
    await refresh(t, fake);
    const first = [...fake.attaches()];
    await fake.request('Target.detachFromTarget', { sessionId: first[0] });
    fake.emit({
      method: 'Target.detachedFromTarget',
      params: { sessionId: first[0], targetId: 'page-1' },
    });
    await refresh(t, fake);
    const unchanged = [...fake.attaches()];
    fake.targets.get('page-1').url = NEXT;
    await refresh(t, fake);
    const after = fake.attaches();
    return () => {
      assert.deepEqual(first, ['session-1']);
      assert.deepEqual(unchanged, ['session-1'], 'the same document is not attached again');
      assert.deepEqual(after, ['session-1', 'session-2'], 'the new document is attached');
    };
  },
  'a nested detach keeps the parent session tracked': async (t, connect) => {
    const fake = extension(t, connect);
    const parent = (
      await fake.request('Target.attachToTarget', { targetId: 'page-1', flatten: true })
    ).result.sessionId;
    fake.emit({
      method: 'Target.attachedToTarget',
      sessionId: parent,
      params: {
        sessionId: 'nested',
        targetInfo: { targetId: 'frame-1', type: 'iframe', url: FIRST },
        waitingForDebugger: false,
      },
    });
    fake.emit({
      method: 'Target.detachedFromTarget',
      sessionId: parent,
      params: { sessionId: 'nested', targetId: 'frame-1' },
    });
    fake.emit({
      method: 'Page.frameStoppedLoading',
      sessionId: parent,
      params: { frameId: 'page-1' },
    });
    fake.emit({
      method: 'Page.frameStoppedLoading',
      sessionId: 'nested',
      params: { frameId: 'frame-1' },
    });
    const stopped = fake.delivered
      .filter((message) => message.method === 'Page.frameStoppedLoading')
      .map((message) => message.sessionId);
    return () =>
      assert.deepEqual(stopped, [parent], 'the parent still delivers, the detached child does not');
  },
  'a page detached before its announcement is never announced': async (t, connect) => {
    t.mock.timers.enable({ apis: ['setInterval'] });
    const fake = extension(t, connect);
    fake.hold(({ method }) => method === 'Target.getTargetInfo');
    const answered = fake.start('Target.setAutoAttach', PAGES);
    await fake.waitHeld('Target.getTargetInfo');
    const session =
      fake.sent.find((entry) => entry.method === 'Target.attachToTarget') && 'session-1';
    fake.emit({
      method: 'Target.detachedFromTarget',
      params: { sessionId: session, targetId: 'page-1' },
    });
    fake.release();
    await answered();
    const about = fake.delivered.filter((message) => message.params?.sessionId === session);
    return () =>
      assert.deepEqual(
        about.map((message) => message.method),
        [],
        'nothing about it reaches the client'
      );
  },
};

for (const [name, run] of Object.entries(CASES))
  test(`extension sessions: ${name}`, { timeout: 30000 }, async (t) => {
    (await run(t, stockConnection))();
  });

const MUTANT_ROWS = [
  [
    'seen-kept',
    'a released page is attached again once it commits a new document',
    /the new document is attached/,
  ],
  [
    'parent-untracked',
    'a nested detach keeps the parent session tracked',
    /the parent still delivers/,
  ],
  [
    'announce-detached',
    'a page detached before its announcement is never announced',
    /nothing about it reaches the client/,
  ],
];

for (const [mutant, name, reason] of MUTANT_ROWS)
  test(`extension sessions mutant: ${mutant}`, { timeout: 30000 }, async (t) => {
    const check = await CASES[name](t, await loadConnection(mutant));
    assert.throws(check, reason);
  });

const stopped = (fake, sessionId) =>
  fake.delivered.filter(
    (message) => message.method === 'Page.frameStoppedLoading' && message.sessionId === sessionId
  ).length;
const stop = (fake, sessionId) =>
  fake.emit({ method: 'Page.frameStoppedLoading', sessionId, params: { frameId: 'page-1' } });
const TABS = { ...PAGES, filter: [{ type: 'tab' }] };

const descend = (fake, parent) =>
  fake.emit({
    method: 'Target.attachedToTarget',
    sessionId: parent,
    params: {
      sessionId: 'descendant',
      targetInfo: { targetId: 'frame-1', type: 'iframe', url: FIRST },
      waitingForDebugger: false,
    },
  });
const evict = (fake) => {
  for (let n = 0; n < 1100; n++)
    fake.emit({ method: 'Target.detachedFromTarget', params: { sessionId: `other-${n}` } });
};

const ROUND = {
  'a browser-root detach ends a flat session': async (t, connect) => {
    const fake = extension(t, connect);
    const { sessionId } = (
      await fake.request('Target.attachToTarget', { targetId: 'page-1', flatten: true })
    ).result;
    fake.emit({ method: 'Target.detachedFromTarget', params: { sessionId, targetId: 'page-1' } });
    stop(fake, sessionId);
    return () => assert.equal(stopped(fake, sessionId), 0, 'an ended session delivers nothing');
  },
  'a detaching session ends its descendants': async (t, connect) => {
    const fake = extension(t, connect);
    const { sessionId } = (
      await fake.request('Target.attachToTarget', { targetId: 'page-1', flatten: true })
    ).result;
    fake.emit({
      method: 'Target.attachedToTarget',
      sessionId,
      params: {
        sessionId: 'descendant',
        targetInfo: { targetId: 'frame-1', type: 'iframe', url: FIRST },
        waitingForDebugger: false,
      },
    });
    fake.emit({ method: 'Target.detachedFromTarget', params: { sessionId, targetId: 'page-1' } });
    stop(fake, 'descendant');
    return () => assert.equal(stopped(fake, 'descendant'), 0, 'a descendant delivers nothing');
  },
  'a detach before the attach result keeps the dead session untracked': async (t, connect) => {
    const fake = extension(t, connect);
    fake.hold(({ method }) => method === 'Target.attachToTarget');
    const reply = fake.start('Target.attachToTarget', { targetId: 'page-1', flatten: true });
    await fake.waitHeld('Target.attachToTarget');
    fake.emit({
      method: 'Target.attachedToTarget',
      params: {
        sessionId: 'session-1',
        targetInfo: { targetId: 'page-1', type: 'page', url: FIRST },
        waitingForDebugger: false,
      },
    });
    fake.emit({
      method: 'Target.detachedFromTarget',
      params: { sessionId: 'session-1', targetId: 'page-1' },
    });
    fake.release();
    await reply();
    stop(fake, 'session-1');
    return () => {
      assert.deepEqual(fake.attaches(), [], 'the dead attachment is not replayed');
      assert.equal(stopped(fake, 'session-1'), 0, 'the dead session delivers nothing');
    };
  },
  'a detach answered without an event ends the session': async (t, connect) => {
    const fake = extension(t, connect);
    const { sessionId } = (
      await fake.request('Target.attachToTarget', { targetId: 'page-1', flatten: true })
    ).result;
    await fake.request('Target.detachFromTarget', { sessionId });
    stop(fake, sessionId);
    return () => {
      assert.ok(
        fake.sent.some(
          (entry) =>
            entry.method === 'Target.detachFromTarget' && entry.params.sessionId === sessionId
        ),
        'the detach reaches the browser'
      );
      assert.equal(stopped(fake, sessionId), 0, 'a detached session delivers nothing');
    };
  },
  'a stale detach leaves a reused session id attached': async (t, connect) => {
    const fake = extension(t, connect);
    fake.targets.set('page-2', { targetId: 'page-2', type: 'page', url: NEXT, title: '' });
    fake.reuse('reused');
    await fake.request('Target.attachToTarget', { targetId: 'page-1', flatten: true });
    await fake.request('Target.detachFromTarget', { sessionId: 'reused' });
    await fake.request('Target.attachToTarget', { targetId: 'page-2', flatten: true });
    fake.emit({
      method: 'Target.detachedFromTarget',
      params: { sessionId: 'reused', targetId: 'page-1' },
    });
    stop(fake, 'reused');
    return () => assert.equal(stopped(fake, 'reused'), 1, 'the newer attachment still delivers');
  },
  'a tab child that detaches during its announcement is never announced': async (t, connect) => {
    const fake = extension(t, connect);
    await fake.request('Target.setAutoAttach', TABS);
    const [tab] = fake.attaches();
    fake.hold(({ method }) => method === 'Target.getTargetInfo');
    const answered = fake.start('Target.setAutoAttach', PAGES, tab);
    await fake.waitHeld('Target.getTargetInfo');
    fake.emit({
      method: 'Target.detachedFromTarget',
      params: { sessionId: 'session-1', targetId: 'page-1' },
    });
    fake.release();
    await answered();
    const about = fake.delivered.filter((message) => message.params?.sessionId === 'session-1');
    return () =>
      assert.deepEqual(
        about.map((message) => message.method),
        [],
        'nothing about the child reaches the client'
      );
  },
  'an announced child accepts a detach on its tab': async (t, connect) => {
    const fake = extension(t, connect);
    await fake.request('Target.setAutoAttach', TABS);
    const [tab] = fake.attaches();
    let reply;
    fake.onAnnouncement(({ sessionId, params }) => {
      if (sessionId === tab)
        reply = fake.start('Target.detachFromTarget', { sessionId: params.sessionId }, tab);
    });
    await fake.request('Target.setAutoAttach', PAGES, tab);
    const answer = await reply?.();
    return () =>
      assert.deepEqual(answer?.result, {}, 'the announced child accepts a tab-scoped detach');
  },
  'removing a listed tab releases its pending child in the browser': async (t, connect) => {
    t.mock.timers.enable({ apis: ['setInterval'] });
    const fake = extension(t, connect);
    await fake.request('Target.setAutoAttach', TABS);
    const [tab] = fake.attaches();
    fake.hold(({ method }) => method === 'Target.getTargetInfo');
    const enable = fake.start('Target.setAutoAttach', PAGES, tab);
    await fake.waitHeld('Target.getTargetInfo');
    fake.targets.delete('page-1');
    await refresh(t, fake, TABS);
    const detached = fake.sent.filter(
      ({ method, params }) =>
        method === 'Target.detachFromTarget' && params.sessionId === 'session-1'
    );
    fake.release();
    await enable();
    return () =>
      assert.equal(detached.length, 1, 'removing the listed tab detaches its pending child once');
  },
  'a native child detach is routed to its tab before the tab detach completes': async (
    t,
    connect
  ) => {
    const fake = extension(t, connect);
    await fake.request('Target.setAutoAttach', TABS);
    const [tab] = fake.attaches();
    await fake.request('Target.setAutoAttach', PAGES, tab);
    fake.hold(({ method }) => method === 'Target.detachFromTarget');
    const done = fake.start('Target.detachFromTarget', { sessionId: tab });
    await fake.waitHeld('Target.detachFromTarget');
    fake.emit({
      method: 'Target.detachedFromTarget',
      params: { sessionId: 'session-1', targetId: 'page-1' },
    });
    fake.release();
    await done();
    const notices = fake.delivered.filter(({ method }) => method === 'Target.detachedFromTarget');
    return () =>
      assert.deepEqual(
        notices.map(({ params, sessionId }) => [params.sessionId, sessionId]),
        [
          ['session-1', tab],
          [tab, undefined],
        ],
        'the child detach precedes the tab detach'
      );
  },
  'dropping a tab releases its page child': async (t, connect) => {
    const fake = extension(t, connect);
    await fake.request('Target.setAutoAttach', TABS);
    const [tab] = fake.attaches();
    await fake.request('Target.setAutoAttach', PAGES, tab);
    await fake.request('Target.detachFromTarget', { sessionId: tab });
    const mark = fake.delivered.length;
    stop(fake, 'session-1');
    fake.emit({
      method: 'Target.detachedFromTarget',
      params: { sessionId: 'session-1', targetId: 'page-1' },
    });
    return () => {
      assert.equal(stopped(fake, 'session-1'), 0, 'a released child delivers no events');
      assert.ok(
        fake.sent.some(
          (entry) =>
            entry.method === 'Target.detachFromTarget' && entry.params.sessionId === 'session-1'
        ),
        'the page child is detached in the browser'
      );
      assert.deepEqual(
        fake.delivered.slice(mark).filter((message) => message.sessionId === tab),
        [],
        'a dropped tab gets no late child detach'
      );
    };
  },
  'a tab dropped during its page attach does not register the page': async (t, connect) => {
    const fake = extension(t, connect);
    await fake.request('Target.setAutoAttach', TABS);
    const [tab] = fake.attaches();
    fake.hold(({ method }) => method === 'Target.attachToTarget');
    const answered = fake.start('Target.setAutoAttach', PAGES, tab);
    await fake.waitHeld('Target.attachToTarget');
    await fake.request('Target.detachFromTarget', { sessionId: tab });
    const before = fake.sent.length;
    fake.release();
    fake.hold(({ method }) => method === 'Target.getTargetInfo');
    await fake.waitFor(
      'the next browser command after the page attach returns',
      () => fake.sent.length > before
    );
    stop(fake, 'session-1');
    fake.release();
    await answered();
    return () => {
      assert.ok(
        fake.sent.some(
          (entry) =>
            entry.method === 'Target.detachFromTarget' && entry.params.sessionId === 'session-1'
        ),
        'the late page attachment is detached in the browser'
      );
      assert.deepEqual(
        fake.delivered.filter(
          (message) =>
            message.params?.sessionId === 'session-1' || message.sessionId === 'session-1'
        ),
        [],
        'the page of a dropped tab is not registered'
      );
    };
  },
  'a tab dropped during its page read does not announce the page': async (t, connect) => {
    const fake = extension(t, connect);
    await fake.request('Target.setAutoAttach', TABS);
    const [tab] = fake.attaches();
    fake.hold(({ method }) => method === 'Target.getTargetInfo');
    const answered = fake.start('Target.setAutoAttach', PAGES, tab);
    await fake.waitHeld('Target.getTargetInfo');
    await fake.request('Target.detachFromTarget', { sessionId: tab });
    fake.release();
    await answered();
    stop(fake, 'session-1');
    return () => {
      assert.deepEqual(
        fake.delivered.filter(
          (message) =>
            message.params?.sessionId === 'session-1' || message.sessionId === 'session-1'
        ),
        [],
        'the page of a dropped tab is not announced'
      );
      assert.ok(
        fake.sent.some(
          (entry) =>
            entry.method === 'Target.detachFromTarget' && entry.params.sessionId === 'session-1'
        ),
        'the page of a dropped tab is detached'
      );
    };
  },
  'an id-only detach before the attach result ends the attachment': async (t, connect) => {
    const fake = extension(t, connect);
    fake.hold(({ method }) => method === 'Target.attachToTarget');
    const reply = fake.start('Target.attachToTarget', { targetId: 'page-1', flatten: true });
    await fake.waitHeld('Target.attachToTarget');
    fake.emit({ method: 'Target.detachedFromTarget', params: { sessionId: 'session-1' } });
    fake.release();
    const answered = await reply();
    stop(fake, 'session-1');
    return () => {
      assert.equal(stopped(fake, 'session-1'), 0, 'the dead session delivers nothing');
      assert.deepEqual(
        answered.error,
        { code: -32000, message: PROTECTED },
        'the dead attachment is refused'
      );
    };
  },
  'a stale detach does not reach the client': async (t, connect) => {
    const fake = extension(t, connect);
    fake.targets.set('page-2', { targetId: 'page-2', type: 'page', url: NEXT, title: '' });
    fake.reuse('reused');
    await fake.request('Target.attachToTarget', { targetId: 'page-1', flatten: true });
    await fake.request('Target.detachFromTarget', { sessionId: 'reused' });
    await fake.request('Target.attachToTarget', { targetId: 'page-2', flatten: true });
    const mark = fake.delivered.length;
    fake.emit({
      method: 'Target.detachedFromTarget',
      params: { sessionId: 'reused', targetId: 'page-1' },
    });
    return () =>
      assert.deepEqual(fake.delivered.slice(mark), [], 'the stale detach is not delivered');
  },
  'an ended descendant stays ended after its marker is evicted': async (t, connect) => {
    const fake = extension(t, connect);
    const { sessionId } = (
      await fake.request('Target.attachToTarget', { targetId: 'page-1', flatten: true })
    ).result;
    fake.emit({
      method: 'Target.attachedToTarget',
      sessionId,
      params: {
        sessionId: 'descendant',
        targetInfo: { targetId: 'frame-1', type: 'iframe', url: FIRST },
        waitingForDebugger: false,
      },
    });
    fake.emit({ method: 'Target.detachedFromTarget', params: { sessionId, targetId: 'page-1' } });
    for (let n = 0; n < 1100; n++)
      fake.emit({ method: 'Target.detachedFromTarget', params: { sessionId: `other-${n}` } });
    stop(fake, 'descendant');
    return () =>
      assert.equal(stopped(fake, 'descendant'), 0, 'the ended descendant delivers nothing');
  },
  'a detach during the page read refuses the document it read': async (t, connect) => {
    t.mock.timers.enable({ apis: ['setInterval'] });
    const fake = extension(t, connect);
    fake.hold(({ method }) => method === 'Target.getTargetInfo');
    const answered = fake.start('Target.setAutoAttach', PAGES);
    await fake.waitHeld('Target.getTargetInfo');
    fake.targets.get('page-1').url = NEXT;
    fake.emit({
      method: 'Target.detachedFromTarget',
      params: { sessionId: 'session-1', targetId: 'page-1' },
    });
    fake.release();
    await answered();
    await refresh(t, fake);
    const attaching = fake.sent.filter((entry) => entry.method === 'Target.attachToTarget');
    return () =>
      assert.equal(attaching.length, 1, 'the document cut during its read is not attached again');
  },
  'an ended session stays silent while another reference remains': async (t, connect) => {
    const fake = extension(t, connect);
    fake.reuse('twice');
    await fake.request('Target.attachToTarget', { targetId: 'page-1', flatten: true });
    await fake.request('Target.attachToTarget', { targetId: 'page-1', flatten: true });
    await fake.request('Target.detachFromTarget', { sessionId: 'twice' });
    stop(fake, 'twice');
    return () => assert.equal(stopped(fake, 'twice'), 0, 'an ended session delivers nothing');
  },
  'a native detach before a synthetic attach returns is never announced': async (t, connect) => {
    const fake = extension(t, connect);
    fake.hold(({ method }) => method === 'Target.attachToTarget');
    const answered = fake.start('Target.setAutoAttach', PAGES);
    await fake.waitHeld('Target.attachToTarget');
    fake.emit({ method: 'Target.detachedFromTarget', params: { sessionId: 'session-1' } });
    fake.release();
    await answered();
    stop(fake, 'session-1');
    return () =>
      assert.deepEqual(
        [fake.attaches(), stopped(fake, 'session-1')],
        [[], 0],
        'the dead synthetic page is neither announced nor registered'
      );
  },
  'a native detach naming the page before its synthetic attach returns ends it': async (
    t,
    connect
  ) => {
    const fake = extension(t, connect);
    fake.hold(({ method }) => method === 'Target.attachToTarget');
    const answered = fake.start('Target.setAutoAttach', PAGES);
    await fake.waitHeld('Target.attachToTarget');
    fake.emit({
      method: 'Target.detachedFromTarget',
      params: { sessionId: 'session-1', targetId: 'page-1' },
    });
    fake.release();
    await answered();
    return () => assert.deepEqual(fake.attaches(), [], 'the named dead page is not announced');
  },
  'two page enables on one tab attach one page': async (t, connect) => {
    const fake = extension(t, connect);
    await fake.request('Target.setAutoAttach', TABS);
    const [tab] = fake.attaches();
    fake.hold(({ method }) => method === 'Target.attachToTarget');
    const first = fake.start('Target.setAutoAttach', PAGES, tab);
    const second = fake.start('Target.setAutoAttach', PAGES, tab);
    await fake.waitHeld('Target.attachToTarget');
    await fake.request('Browser.getVersion');
    fake.release();
    await Promise.all([first(), second()]);
    const attaching = fake.sent.filter((entry) => entry.method === 'Target.attachToTarget');
    return () => assert.equal(attaching.length, 1, 'one page child per tab');
  },
  'a mismatched page read does not supply the announcement': async (t, connect) => {
    const fake = extension(t, connect);
    fake.fresh({ targetId: 'other', url: NEXT });
    await fake.request('Target.setAutoAttach', PAGES);
    const announced = fake.delivered.find(
      (message) => message.method === 'Target.attachedToTarget'
    );
    return () =>
      assert.deepEqual(
        [announced?.params.targetInfo.targetId, announced?.params.targetInfo.url],
        ['page-1', FIRST],
        'the announcement keeps the listed page'
      );
  },
  'a detached tab child ends its descendants': async (t, connect) => {
    const fake = extension(t, connect);
    await fake.request('Target.setAutoAttach', TABS);
    const [tab] = fake.attaches();
    await fake.request('Target.setAutoAttach', PAGES, tab);
    descend(fake, 'session-1');
    fake.emit({
      method: 'Target.detachedFromTarget',
      params: { sessionId: 'session-1', targetId: 'page-1' },
    });
    evict(fake);
    stop(fake, 'descendant');
    return () => assert.equal(stopped(fake, 'descendant'), 0, 'the descendant delivers nothing');
  },
  'a dropped tab ends its child descendants': async (t, connect) => {
    const fake = extension(t, connect);
    await fake.request('Target.setAutoAttach', TABS);
    const [tab] = fake.attaches();
    await fake.request('Target.setAutoAttach', PAGES, tab);
    descend(fake, 'session-1');
    await fake.request('Target.detachFromTarget', { sessionId: tab });
    evict(fake);
    stop(fake, 'descendant');
    return () => assert.equal(stopped(fake, 'descendant'), 0, 'the descendant delivers nothing');
  },
  'a page detached during its announcement ends its descendants': async (t, connect) => {
    const fake = extension(t, connect);
    fake.hold(({ method }) => method === 'Target.getTargetInfo');
    const answered = fake.start('Target.setAutoAttach', PAGES);
    await fake.waitHeld('Target.getTargetInfo');
    descend(fake, 'session-1');
    fake.emit({
      method: 'Target.detachedFromTarget',
      params: { sessionId: 'session-1', targetId: 'page-1' },
    });
    fake.release();
    await answered();
    evict(fake);
    stop(fake, 'descendant');
    return () => assert.equal(stopped(fake, 'descendant'), 0, 'the descendant delivers nothing');
  },
  'a tab dropped during its page read ends the page descendants': async (t, connect) => {
    const fake = extension(t, connect);
    await fake.request('Target.setAutoAttach', TABS);
    const [tab] = fake.attaches();
    fake.hold(({ method }) => method === 'Target.getTargetInfo');
    const answered = fake.start('Target.setAutoAttach', PAGES, tab);
    await fake.waitHeld('Target.getTargetInfo');
    descend(fake, 'session-1');
    await fake.request('Target.detachFromTarget', { sessionId: tab });
    fake.release();
    await answered();
    evict(fake);
    stop(fake, 'descendant');
    return () => assert.equal(stopped(fake, 'descendant'), 0, 'the descendant delivers nothing');
  },
  'the refused document is the newest one known': async (t, connect) => {
    t.mock.timers.enable({ apis: ['setInterval'] });
    const fake = extension(t, connect);
    fake.fresh({ url: NEXT });
    await fake.request('Target.setAutoAttach', PAGES);
    const [first] = fake.attaches();
    fake.targets.get('page-1').url = NEXT;
    await fake.request('Target.detachFromTarget', { sessionId: first });
    fake.emit({
      method: 'Target.detachedFromTarget',
      params: { sessionId: first, targetId: 'page-1' },
    });
    await refresh(t, fake);
    return () =>
      assert.deepEqual(fake.attaches(), [first], 'the cut document is not attached again');
  },
};

for (const [name, run] of Object.entries(ROUND))
  test(`extension sessions: ${name}`, { timeout: 30000 }, async (t) => {
    (await run(t, stockConnection))();
  });

const ROUND_MUTANTS = [
  [
    'page-not-recorded',
    'an announced child accepts a detach on its tab',
    /the announced child accepts a tab-scoped detach/,
  ],
  [
    'detach-published-only',
    'removing a listed tab releases its pending child in the browser',
    /removing the listed tab detaches its pending child once/,
  ],
  [
    'synthetic-dead-announced',
    'a native detach before a synthetic attach returns is never announced',
    /the dead synthetic page is neither announced nor registered/,
  ],
  [
    'synthetic-dead-targetless',
    'a native detach naming the page before its synthetic attach returns ends it',
    /the named dead page is not announced/,
  ],
  ['tab-enable-doubled', 'two page enables on one tab attach one page', /one page child per tab/],
  [
    'mismatched-metadata',
    'a mismatched page read does not supply the announcement',
    /the announcement keeps the listed page/,
  ],
  [
    'tab-descendants-kept',
    'a detached tab child ends its descendants',
    /the descendant delivers nothing/,
  ],
  [
    'drop-descendants-kept',
    'a dropped tab ends its child descendants',
    /the descendant delivers nothing/,
  ],
  [
    'announcing-descendants-kept',
    'a page detached during its announcement ends its descendants',
    /the descendant delivers nothing/,
  ],
  [
    'release-descendants-kept',
    'a tab dropped during its page read ends the page descendants',
    /the descendant delivers nothing/,
  ],
  [
    'tab-attach-unowned',
    'a tab dropped during its page attach does not register the page',
    /the late page attachment is detached in the browser/,
  ],
  [
    'tab-read-unowned',
    'a tab dropped during its page read does not announce the page',
    /the page of a dropped tab is not announced/,
  ],
  [
    'id-only-alive',
    'an id-only detach before the attach result ends the attachment',
    /the dead session delivers nothing/,
  ],
  [
    'dead-returned',
    'an id-only detach before the attach result ends the attachment',
    /the dead attachment is refused/,
  ],
  [
    'stale-delivered',
    'a stale detach does not reach the client',
    /the stale detach is not delivered/,
  ],
  [
    'descendant-counts-kept',
    'an ended descendant stays ended after its marker is evicted',
    /the ended descendant delivers nothing/,
  ],
  [
    'refused-stale-url',
    'a detach during the page read refuses the document it read',
    /the document cut during its read is not attached again/,
  ],
  [
    'flat-kept',
    'an ended session stays silent while another reference remains',
    /an ended session delivers nothing/,
  ],
  ['descendants-kept', 'a detaching session ends its descendants', /a descendant delivers nothing/],
  [
    'dead-replayed',
    'a detach before the attach result keeps the dead session untracked',
    /the dead session delivers nothing/,
  ],
  [
    'reply-detach-kept',
    'a detach answered without an event ends the session',
    /a detached session delivers nothing/,
  ],
  [
    'reuse-unchecked',
    'a stale detach leaves a reused session id attached',
    /the newer attachment still delivers/,
  ],
  [
    'tab-child-announced',
    'a tab child that detaches during its announcement is never announced',
    /nothing about the child reaches the client/,
  ],
  [
    'tab-child-kept',
    'dropping a tab releases its page child',
    /a dropped tab gets no late child detach/,
  ],
  [
    'listed-only',
    'the refused document is the newest one known',
    /the cut document is not attached again/,
  ],
];

for (const [mutant, name, reason] of ROUND_MUTANTS)
  test(`extension sessions mutant: ${mutant}`, { timeout: 30000 }, async (t) => {
    const check = await ROUND[name](t, await loadConnection(mutant));
    assert.throws(check, reason);
  });

async function shownTab(t, reuse) {
  const fake = extension(t, stockConnection);
  if (reuse) fake.reuse(reuse);
  await fake.request('Target.setAutoAttach', TABS);
  const [tab] = fake.attaches();
  await fake.request('Target.setAutoAttach', PAGES, tab);
  const child = fake.attaches()[1];
  assert.ok(child);
  const detach = { sessionId: child };
  const count = () =>
    fake.sent.filter((m) => m.method === 'Target.detachFromTarget' && m.params.sessionId === child)
      .length;
  return { fake, tab, child, detach, count };
}

for (const failure of [false, true])
  test('tab retirement joins an explicit pending child detach without changing its reply: ' +
    failure, { timeout: 8000 }, async (t) => {
    const { fake, tab, child, detach, count } = await shownTab(t);
    if (failure) fake.failDetach(new Error('ordinary fixture detach refusal'));
    fake.hold((m) => m.method === 'Target.detachFromTarget');
    const closeChild = fake.start('Target.detachFromTarget', detach, tab);
    await fake.waitHeld('Target.detachFromTarget');
    const closeTab = fake.start('Target.detachFromTarget', { sessionId: tab });
    await fake.request('Browser.getVersion');
    assert.equal(count(), 1, 'one physical attempt while both logical routes await it');
    fake.release();
    const [first, outer] = await Promise.all([closeChild(), closeTab()]);
    assert.equal(first.sessionId, tab);
    if (failure) {
      assert.equal(first.result, undefined);
      assert.deepEqual(first.error, { code: -32000, message: 'ordinary fixture detach refusal' });
    } else {
      assert.equal(first.error, undefined);
      assert.deepEqual(first.result, {});
    }
    assert.deepEqual(outer.result, {});
    assert.equal(outer.sessionId, undefined);
    assert.notEqual(outer.id, first.id);
    assert.equal(count(), 1);
    assert.ok(
      !fake.delivered.some(
        (m) => m.method === 'Target.detachedFromTarget' && m.params.sessionId === child
      ),
      'no fabricated native child event'
    );
  });

test('two explicitly requested detaches keep their own out-of-order answers; tab cleanup adds no third send', {
  timeout: 8000,
}, async (t) => {
  const { fake, tab, detach, count } = await shownTab(t);
  fake.hold((m) => m.method === 'Target.detachFromTarget');
  const first = fake.start('Target.detachFromTarget', detach, tab);
  await fake.waitHeld('Target.detachFromTarget');
  fake.hold(() => false);
  const second = await fake.request('Target.detachFromTarget', detach, tab);
  assert.deepEqual(second.result, {});
  const tabReply = fake.start('Target.detachFromTarget', { sessionId: tab });
  await fake.request('Browser.getVersion');
  fake.failDetach(new Error('first fixture refusal'));
  fake.release();
  const denied = await first();
  assert.equal(denied.error?.message, 'first fixture refusal');
  assert.equal(denied.result, undefined);
  assert.notEqual(denied.id, second.id);
  assert.deepEqual((await tabReply()).result, {});
  assert.equal(count(), 2, 'exactly the two requests the caller sent');
});

test('an errored explicit child detach is not retried by later cleanup of that tab generation', {
  timeout: 8000,
}, async (t) => {
  const { fake, tab, detach, count } = await shownTab(t);
  fake.failDetach(new Error('ordinary fixture error'));
  const first = await fake.request('Target.detachFromTarget', detach, tab);
  assert.equal(first.error?.message, 'ordinary fixture error');
  const parent = await fake.request('Target.detachFromTarget', { sessionId: tab });
  assert.deepEqual(parent.result, {});
  assert.equal(count(), 1);
});

for (const reuse of [undefined, 'reused-child'])
  test('a replacement child cannot inherit an old pending detach: ' + (reuse ?? 'new ID'), {
    timeout: 8000,
  }, async (t) => {
    const { fake, tab, child, detach, count } = await shownTab(t, reuse);
    fake.hold((m) => m.method === 'Target.detachFromTarget');
    const original = fake.physical(child);
    assert.ok(original);
    const first = fake.start('Target.detachFromTarget', detach, tab);
    await fake.waitHeld('Target.detachFromTarget');
    fake.emit({
      method: 'Target.detachedFromTarget',
      params: { targetId: 'page-1', sessionId: child },
    });
    const mark = fake.delivered.length;
    await fake.request('Target.setAutoAttach', PAGES, tab);
    const replacement = fake.delivered
      .slice(mark)
      .find((m) => m.method === 'Target.attachedToTarget' && m.sessionId === tab)?.params.sessionId;
    assert.ok(replacement);
    assert.equal(replacement === child, !!reuse);
    const current = fake.physical(replacement);
    assert.ok(current && current !== original, 'independent current backend generation');
    if (!reuse) {
      stop(fake, replacement);
      assert.equal(
        stopped(fake, replacement),
        1,
        'the unrelated session is tracked before the old reply'
      );
    }
    fake.release();
    assert.deepEqual((await first()).result, {});
    if (!reuse) {
      stop(fake, replacement);
      assert.equal(
        stopped(fake, replacement),
        2,
        'the unrelated session is still tracked after the old reply'
      );
    }
    assert.equal(count(), 1);
    assert.equal(
      fake.physical(replacement),
      current,
      'old completion did not remove the replacement from the backend table'
    );
    const now = await fake.request('Target.detachFromTarget', { sessionId: replacement }, tab);
    assert.deepEqual(now.result, {});
    const calls = fake.sent.filter((m) => m.method === 'Target.detachFromTarget');
    assert.deepEqual(
      calls.map((m) => m.params.sessionId),
      [child, replacement],
      'independent current request, not an old retry'
    );
  });

for (const scoped of [false, true])
  test('detach receipt cannot name a not-yet-published reused child (scoped: ' + scoped + ')', {
    timeout: 8000,
  }, async (t) => {
    const { fake, tab, child, detach, count } = await shownTab(t, 'same-child');
    fake.emit({
      method: 'Target.detachedFromTarget',
      params: { targetId: 'page-1', sessionId: child },
    });
    let done;
    const mark = fake.delivered.length;
    let callsAtReceipt;
    fake.readingIdentity(() => {
      callsAtReceipt = fake.attaches().length;
      done = fake.start(
        'Target.detachFromTarget',
        scoped ? detach : { sessionId: tab },
        scoped ? tab : undefined
      );
    });
    await fake.request('Target.setAutoAttach', PAGES, tab);
    assert.equal(callsAtReceipt, 2, 'retirement arrived before the replacement notice');
    const replacement = fake.delivered
      .slice(mark)
      .find((m) => m.method === 'Target.attachedToTarget' && m.sessionId === tab);
    assert.equal(replacement.params.sessionId, child);
    const current = fake.physical(child);
    assert.ok(current);
    const refused = await done();
    assert.equal(fake.physical(child), current);
    assert.ok(refused.error);
    assert.equal(refused.result, undefined);
    assert.ok(
      fake.delivered.indexOf(refused) > fake.delivered.indexOf(replacement),
      'replacement was published before old retirement was dispatched'
    );
    assert.equal(count(), 0, 'no stale detach was sent');
    assert.equal(
      (await fake.request('Target.getTargetInfo', {}, tab)).result.targetInfo.targetId,
      'tab-page-1'
    );
  });

test('old automatic retirement cannot sweep a replacement during its identity read', {
  timeout: 8000,
}, async (t) => {
  const { fake, tab, child, detach, count } = await shownTab(t, 'same-child');
  const original = fake.physical(child);
  const receipt = fake.receipt(child);
  fake.hold((m) => m.method === 'Target.detachFromTarget' || m.method === 'Target.getTargetInfo');
  const first = fake.start('Target.detachFromTarget', detach, tab);
  await fake.waitHeld('Target.detachFromTarget');
  fake.emit({
    method: 'Target.detachedFromTarget',
    params: { targetId: 'page-1', sessionId: child },
  });
  const mark = fake.delivered.length;
  const replacement = fake.start('Target.setAutoAttach', PAGES, tab);
  await fake.waitHeld('Target.getTargetInfo');
  const pending = fake.physical(child);
  assert.ok(pending && pending !== original);
  const old = fake.start('Target.detachFromTarget', { sessionId: tab }, undefined, receipt);
  await fake.request('Browser.getVersion');
  assert.equal(fake.attaches().length, 2, 'replacement is still unpublished at dispatch');
  assert.equal(count(), 1, 'only the original physical request, not the pending generation');
  assert.equal(typeof receipt, 'function');
  const rejected = await old();
  assert.ok(rejected.error);
  assert.equal(rejected.result, undefined);
  assert.equal(fake.physical(child), pending);
  fake.release();
  assert.deepEqual((await first()).result, {});
  assert.deepEqual((await replacement()).result, {});
  assert.deepEqual(
    fake.delivered
      .slice(mark)
      .filter((m) => m.method === 'Target.attachedToTarget')
      .map((m) => [m.sessionId, m.params.sessionId]),
    [[tab, child]]
  );
  assert.equal(fake.physical(child), pending);
  const fresh = await fake.request('Target.detachFromTarget', { sessionId: tab });
  assert.deepEqual(fresh.result, {});
  assert.equal(count(), 2, 'separate current owner request');
  assert.equal(fake.physical(child), undefined);
});

for (const barrier of ['Target.attachToTarget', 'Target.getTargetInfo'])
  test('the tab owner can cancel and reap its own unpublished acquisition during ' + barrier, {
    timeout: 8000,
  }, async (t) => {
    const { fake, tab, child, detach, count } = await shownTab(t, 'same-child');
    assert.deepEqual((await fake.request('Target.detachFromTarget', detach, tab)).result, {});
    fake.emit({
      method: 'Target.detachedFromTarget',
      params: { targetId: 'page-1', sessionId: child },
    });
    const mark = fake.delivered.length;
    fake.hold((m) => m.method === barrier);
    const attach = fake.start('Target.setAutoAttach', PAGES, tab);
    await fake.waitHeld(barrier);
    assert.equal(!!fake.physical(child), barrier === 'Target.getTargetInfo');
    const cancelled = await fake.request('Target.detachFromTarget', { sessionId: tab });
    assert.deepEqual(cancelled.result, {});
    assert.equal(cancelled.sessionId, undefined);
    assert.equal(count(), barrier === 'Target.getTargetInfo' ? 2 : 1);
    fake.release();
    const enabled = await attach();
    assert.deepEqual(enabled.result, {});
    assert.equal(enabled.sessionId, tab);
    assert.notEqual(enabled.id, cancelled.id);
    assert.equal(fake.physical(child), undefined);
    assert.equal(count(), 2, 'one disposal for each generation');
    const notices = fake.delivered.slice(mark).filter((m) => m.method);
    assert.deepEqual(
      notices.map((m) => [m.method, m.params.sessionId]),
      [['Target.detachedFromTarget', tab]]
    );
    assert.ok(!fake.sent.some((m) => m.method === 'Target.closeTarget'));
  });

test('a conflicting page detach does not consume a synthetic route or reroute a native descendant', {
  timeout: 8000,
}, async (t) => {
  const { fake, tab, child } = await shownTab(t);
  const current = fake.physical(child);
  const mark = fake.delivered.length;
  const drop = (id, targetId, sessionId) =>
    fake.emit({
      method: 'Target.detachedFromTarget',
      params: { sessionId: id, targetId },
      sessionId,
    });
  drop(child, 'different-page');
  assert.equal(fake.physical(child), current);
  fake.emit({
    method: 'Target.attachedToTarget',
    sessionId: child,
    params: {
      sessionId: 'descendant',
      targetInfo: { type: 'iframe', targetId: 'inner', url: FIRST },
      waitingForDebugger: false,
    },
  });
  drop('descendant', 'inner', child);
  drop(child, 'page-1');
  await fake.request('Target.setAutoAttach', PAGES, tab);
  const next = fake.attaches().at(-1);
  assert.notEqual(next, child);
  drop(next, undefined);
  assert.deepEqual(
    fake.delivered
      .slice(mark)
      .filter((m) => m.method === 'Target.detachedFromTarget')
      .map((m) => [m.sessionId, m.params.sessionId]),
    [
      [child, 'descendant'],
      [tab, child],
      [tab, next],
    ]
  );
});

test('a tab being removed cannot acquire a new page while the original physical detach is waiting', {
  timeout: 8000,
}, async (t) => {
  const { fake, tab, child, count } = await shownTab(t);
  fake.hold((m) => m.method === 'Target.detachFromTarget');
  const pending = fake.start('Target.detachFromTarget', { sessionId: tab });
  await fake.waitHeld('Target.detachFromTarget');
  fake.emit({
    method: 'Target.detachedFromTarget',
    params: { targetId: 'page-1', sessionId: child },
  });
  const before = fake.sent.filter((m) => m.method === 'Target.attachToTarget').length;
  const attempt = await fake.request('Target.setAutoAttach', PAGES, tab);
  assert.ok(attempt.error);
  assert.equal(fake.sent.filter((m) => m.method === 'Target.attachToTarget').length, before);
  fake.release();
  assert.deepEqual((await pending()).result, {});
  assert.equal(count(), 1);
});

test('closing the adapter does not repeat an ambiguous physical detach of the same child', {
  timeout: 8000,
}, async (t) => {
  const { fake, tab, detach, count } = await shownTab(t);
  fake.hold((m) => m.method === 'Target.detachFromTarget');
  fake.failDetach(new Error('ordinary backend error'));
  fake.start('Target.detachFromTarget', detach, tab);
  await fake.waitHeld('Target.detachFromTarget');
  fake.close();
  fake.release();
  assert.equal(count(), 1);
});

function guardedBrowser(t, connect, trace) {
  const listeners = new Set();
  const sent = [];
  const held = [];
  const targets = new Map([
    ['page-1', { targetId: 'page-1', type: 'page', url: FIRST, title: '' }],
    ['page-2', { targetId: 'page-2', type: 'page', url: NEXT, title: '' }],
  ]);
  const owners = new Map();
  let hold = () => false;
  let sessions = 0;
  let lastAttached;
  const answer = (method, params, sessionId) => {
    if (method === 'Target.attachToTarget') {
      lastAttached = `session-${++sessions}`;
      owners.set(lastAttached, params.targetId);
      return { sessionId: lastAttached };
    }
    const info = targets.get(params.targetId ?? owners.get(sessionId)) ?? targets.get('page-1');
    if (method === 'Target.getTargetInfo') return { targetInfo: { ...info, attached: true } };
    if (method === 'Target.getTargets')
      return { targetInfos: [...targets.values()].map((entry) => ({ ...entry })) };
    if (method === 'Browser.getVersion') return { product: 'Chrome/157', protocolVersion: '1.3' };
    if (method === 'Page.getFrameTree')
      return {
        frameTree: {
          frame: {
            id: info.targetId,
            loaderId: `loader-${info.targetId}`,
            url: info.url,
            securityOrigin: new URL(info.url).origin,
          },
        },
      };
    if (method === 'Page.getNavigationHistory')
      return {
        currentIndex: 0,
        entries: [{ id: 0, url: info.url, userTypedURL: info.url, title: '' }],
      };
    if (method === 'DOM.getDocument')
      return { root: { nodeId: 1, nodeName: '#document', children: [] } };
    if (method === 'DOMSnapshot.captureSnapshot') return { documents: [], strings: [] };
    if (method === 'Runtime.evaluate') return { result: { value: info.url } };
    return {};
  };
  const cdp = {
    on(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    send(method, params = {}, sessionId) {
      const call = { method, params, sessionId, command: trace?.command() };
      sent.push(call);
      const reply = () => {
        call.result = answer(method, params, sessionId);
        return call.result;
      };
      if (hold(call))
        return new Promise((resolve) => {
          held.push(() => resolve(reply()));
          observed.changed();
        });
      return Promise.resolve().then(reply);
    },
  };
  const transport = connect(cdp, EVERY);
  const client = guardProtected(transport, ['https://protected.invalid'], new Map(), {
    kind: 'extension',
    version: '8.0.0',
  });
  trace?.observe(transport);
  const got = [];
  const observed = observeClient(client, sent, got, held);
  t.after(() => client.close());
  return {
    sent,
    got,
    held,
    attached: () => lastAttached,
    emit(event) {
      for (const listener of listeners) listener(event);
    },
    hold(fn) {
      hold = fn;
    },
    release() {
      hold = () => false;
      for (const resume of held.splice(0)) resume();
    },
    ...observed,
    announced: (sessionId) =>
      got.filter(
        (message) =>
          message.method === 'Target.attachedToTarget' && message.params?.sessionId === sessionId
      ),
  };
}

const heldRead = (browser) => {
  let reading = false;
  browser.hold(({ method, params }) => {
    if (method === 'Target.attachToTarget') reading = true;
    return reading && method === 'Target.getTargetInfo' && params.targetId === 'page-1';
  });
  return () => browser.waitFor('held Target.getTargetInfo for page-1', () => browser.held.length);
};

async function tabPageRead(t, connect, detach) {
  const targetId = 'page-1';
  const scope = new AsyncLocalStorage();
  t.after(() => scope.disable());
  const bridge = [];
  const browser = guardedBrowser(t, connect, {
    command: () => scope.getStore(),
    observe(transport) {
      const { send, onmessage } = transport;
      transport.send = function (...args) {
        return scope.run(JSON.parse(args[0]), () => send.apply(this, args));
      };
      transport.onmessage = function (...args) {
        bridge.push(JSON.parse(args[0]));
        return onmessage.apply(this, args);
      };
    },
  });
  assert.deepEqual((await browser.request('Target.setAutoAttach', TABS)).result, {});
  const announcement = await browser.waitFor('published tab for page-1', () =>
    browser.got.find(
      (m) =>
        m.method === 'Target.attachedToTarget' &&
        m.params.targetInfo.type === 'tab' &&
        m.params.targetInfo.targetId === 'tab-' + targetId
    )
  );
  const tab = announcement.params.sessionId;
  assert.ok(tab);
  const onTab = (call) =>
    call.command?.method === 'Target.setAutoAttach' && call.command.sessionId === tab;
  browser.hold((call) => onTab(call) && call.method === 'Target.getTargetInfo');
  const answered = browser.start('Target.setAutoAttach', PAGES, tab);
  await browser.waitFor('held child metadata read for the tab enable', () => browser.held.length);
  const calls = () => browser.sent.filter(onTab);
  const [attach, read] = calls();
  assert.deepEqual(
    calls().map((call) => call.method),
    ['Target.attachToTarget', 'Target.getTargetInfo']
  );
  assert.equal(browser.held.length, 1);
  assert.equal(attach.command, read.command);
  assert.deepEqual(read.command.params, PAGES);
  assert.deepEqual(
    [attach.sessionId, attach.params, read.sessionId, read.params],
    [undefined, { targetId, flatten: true }, undefined, { targetId }]
  );
  const child = attach.result.sessionId;
  assert.ok(tab && child, 'the tab and its child exist');
  assert.equal(read.result, undefined);
  const beforeDetach = bridge.length;
  if (detach)
    browser.emit({ method: 'Target.detachedFromTarget', params: { sessionId: child, targetId } });
  const beforeResume = bridge.length;
  browser.release();
  const reply = await answered();
  assert.deepEqual(reply, { id: read.command.id, sessionId: tab, result: {} });
  assert.equal(read.result.targetInfo.targetId, targetId);
  const terminal = (m) => m.id === reply.id && m.sessionId === tab;
  assert.deepEqual(bridge.filter(terminal), [reply]);
  const end = bridge.findIndex(terminal);
  assert.ok(end >= beforeResume);
  const info = await browser.request('Target.getTargetInfo', {}, tab);
  assert.equal(info.result.targetInfo.targetId, announcement.params.targetInfo.targetId);
  assert.equal((await browser.request('Browser.getVersion')).result.product, 'Chrome/157');
  assert.deepEqual(calls(), [attach, read], 'one acquisition through the tab reply and drain');
  const events = bridge.flatMap((m, i) => {
    if (m.params?.sessionId !== child) return [];
    const phase =
      i < beforeDetach ? 'early' : i < beforeResume ? 'detaching' : i < end ? 'resumed' : 'late';
    return [
      [
        m.method,
        m.sessionId,
        m.params.sessionId,
        m.params.targetInfo?.targetId ?? m.params.targetId,
        phase,
      ],
    ];
  });
  return { browser, bridge, tab, child, targetId, events };
}

const BRIDGE_ANNOUNCEMENT = 'the extension bridge never announces the retired tab child';

async function retiredTabChild(t, connect) {
  const { browser, tab, child, targetId, events } = await tabPageRead(t, connect, true);
  assert.deepEqual(browser.announced(child), [], 'the dead tab child is never announced');
  assert.deepEqual(
    browser.got.filter((m) => m.params?.sessionId === child),
    []
  );
  const attached = events.filter(([method]) => method === 'Target.attachedToTarget');
  const noAnnouncement = () => assert.deepEqual(attached, [], BRIDGE_ANNOUNCEMENT);
  return { tab, child, targetId, events, noAnnouncement };
}

const GUARDED = {
  'through the guard a nested detach keeps the parent tracked and ends the child': async (
    t,
    connect
  ) => {
    const browser = guardedBrowser(t, connect);
    const page = (
      await browser.request('Target.attachToTarget', { targetId: 'page-1', flatten: true })
    ).result?.sessionId;
    await browser.request('Page.enable', {}, page);
    browser.emit({
      method: 'Target.attachedToTarget',
      sessionId: page,
      params: {
        sessionId: 'nested-child',
        targetInfo: { targetId: 'frame-1', type: 'iframe', url: FIRST },
        waitingForDebugger: false,
      },
    });
    browser.emit({
      method: 'Target.detachedFromTarget',
      sessionId: page,
      params: { sessionId: 'nested-child', targetId: 'frame-1' },
    });
    await browser.request('Page.enable', {}, page);
    const mark = browser.got.length;
    browser.emit({
      method: 'Page.frameStoppedLoading',
      sessionId: page,
      params: { frameId: 'page-1' },
    });
    browser.emit({
      method: 'Page.frameStoppedLoading',
      sessionId: 'nested-child',
      params: { frameId: 'frame-1' },
    });
    await browser.request('Page.enable', {}, page);
    const after = browser.got
      .slice(mark)
      .filter((message) => message.method === 'Page.frameStoppedLoading')
      .map((message) => message.sessionId);
    return () => {
      assert.ok(page, 'the client holds the page session');
      assert.deepEqual(after, [page], 'the parent still delivers and the ended child does not');
    };
  },
  'through the guard an attach whose session died before the reply is refused': async (
    t,
    connect
  ) => {
    const browser = guardedBrowser(t, connect);
    await browser.request('Browser.getVersion');
    browser.hold(({ method }) => method === 'Target.attachToTarget');
    const reply = browser.start('Target.attachToTarget', { targetId: 'page-1', flatten: true });
    await browser.waitFor('held Target.attachToTarget for page-1', () => browser.held.length);
    browser.emit({ method: 'Target.detachedFromTarget', params: { sessionId: 'session-1' } });
    browser.release();
    const answered = await reply();
    return () =>
      assert.deepEqual(
        [Boolean(answered?.error), answered?.result?.sessionId],
        [true, undefined],
        'the client gets a refusal and no session for a dead attachment'
      );
  },
  'through the guard a tab child that detaches during its announcement is never announced': async (
    t,
    connect
  ) => {
    const { events, noAnnouncement } = await retiredTabChild(t, connect);
    return () => {
      noAnnouncement();
      assert.deepEqual(events, [], 'no spurious bridge notification for the retired child');
    };
  },
  'through the guard a page that detaches during its announcement is never announced': async (
    t,
    connect
  ) => {
    const browser = guardedBrowser(t, connect);
    const reading = heldRead(browser);
    const answered = browser.start('Target.setAutoAttach', PAGES);
    await reading();
    const page = browser.attached();
    browser.emit({
      method: 'Target.detachedFromTarget',
      params: { sessionId: page, targetId: 'page-1' },
    });
    browser.release();
    await answered();
    await browser.request('Browser.getVersion');
    return () => {
      assert.ok(page, 'the page was attached');
      assert.deepEqual(browser.announced(page), [], 'the dead page is never announced');
    };
  },
  'through the guard a stale detach naming another target does not reach the client': async (
    t,
    connect
  ) => {
    const browser = guardedBrowser(t, connect);
    const page = (
      await browser.request('Target.attachToTarget', { targetId: 'page-2', flatten: true })
    ).result?.sessionId;
    await browser.request('Browser.getVersion');
    const mark = browser.got.length;
    browser.emit({
      method: 'Target.detachedFromTarget',
      params: { sessionId: page, targetId: 'page-1' },
    });
    await browser.request('Browser.getVersion');
    const detached = browser.got
      .slice(mark)
      .filter((message) => message.method === 'Target.detachedFromTarget');
    return () => {
      assert.ok(page, 'the client holds the page session');
      assert.deepEqual(detached, [], 'the stale detach does not reach the client');
    };
  },
};

for (const [name, run] of Object.entries(GUARDED))
  test(`extension sessions: ${name}`, { timeout: 30000 }, async (t) => {
    (await run(t, stockConnection))();
  });

const GUARDED_MUTANTS = [
  [
    'parent-untracked',
    'through the guard a nested detach keeps the parent tracked and ends the child',
    /the parent still delivers and the ended child does not/,
  ],
  [
    'dead-returned',
    'through the guard an attach whose session died before the reply is refused',
    /the client gets a refusal and no session for a dead attachment/,
  ],
  [
    'announce-detached',
    'through the guard a page that detaches during its announcement is never announced',
    /the dead page is never announced/,
  ],
  [
    'stale-delivered',
    'through the guard a stale detach naming another target does not reach the client',
    /the stale detach does not reach the client/,
  ],
];

for (const [mutant, name, reason] of GUARDED_MUTANTS)
  test(`extension sessions guarded mutant: ${mutant}`, { timeout: 30000 }, async (t) => {
    const check = await GUARDED[name](t, await loadConnection(mutant));
    assert.throws(check, reason);
  });

test('extension sessions guarded mutant: tab-child-announced', { timeout: 30000 }, async (t) => {
  const connect = await loadConnection('tab-child-announced');
  const { tab, child, targetId, events, noAnnouncement } = await retiredTabChild(t, connect);
  const stale = ['Target.attachedToTarget', tab, child, targetId, 'resumed'];
  assert.deepEqual(events, [
    ['Target.detachedFromTarget', tab, child, targetId, 'detaching'],
    stale,
  ]);
  assert.throws(noAnnouncement, (error) => {
    assert.ok(error instanceof assert.AssertionError);
    assert.equal(error.code, 'ERR_ASSERTION');
    assert.equal(error.operator, 'deepStrictEqual');
    assert.equal(error.message.split('\n')[0], BRIDGE_ANNOUNCEMENT);
    assert.deepEqual(error.expected, []);
    assert.deepEqual(error.actual, [stale]);
    return true;
  });
});

for (const mutant of [undefined, 'tab-child-announced'])
  test('extension sessions: the live tab child delivers through the guard: ' +
    (mutant ?? 'stock'), { timeout: 30000 }, async (t) => {
    const { browser, bridge, tab, child, targetId, events } = await tabPageRead(
      t,
      await loadConnection(mutant),
      false
    );
    assert.deepEqual(events, [['Target.attachedToTarget', tab, child, targetId, 'resumed']]);
    const notices = browser.announced(child);
    assert.equal(notices.length, 1);
    const notice = notices[0];
    assert.deepEqual(
      [
        notice.sessionId,
        notice.params.targetInfo.type,
        notice.params.targetInfo.targetId,
        notice.params.targetInfo.url,
      ],
      [tab, 'page', targetId, FIRST]
    );
    const session = notice.params.sessionId;
    const mark = browser.sent.length;
    const enabled = await browser.request('Page.enable', {}, session);
    assert.deepEqual(enabled.result, {});
    assert.equal(enabled.sessionId, session);
    assert.equal(
      browser.sent
        .slice(mark)
        .filter(
          (m) =>
            m.method === 'Page.enable' &&
            m.sessionId === session &&
            m.command?.id === enabled.id &&
            m.command.sessionId === session
        ).length,
      1
    );
    const event = {
      method: 'Page.frameStoppedLoading',
      sessionId: session,
      params: { frameId: targetId },
    };
    const sentAt = bridge.length;
    const publicAt = browser.got.length;
    browser.emit(event);
    const matching = (m) => m.method === event.method && m.sessionId === session;
    await browser.waitFor('stopped-loading event on the issued ordinary child', () =>
      browser.got.slice(publicAt).some(matching)
    );
    assert.deepEqual(bridge.slice(sentAt).filter(matching), [event]);
    assert.deepEqual(browser.got.slice(publicAt).filter(matching), [event]);
  });

test('extension sessions: a command queued before a detach is still sent by the adapter alone', {
  timeout: 30000,
}, async (t) => {
  const fake = extension(t, stockConnection);
  const { sessionId } = (
    await fake.request('Target.attachToTarget', { targetId: 'page-1', flatten: true })
  ).result;
  fake.hold(({ method }) => method === 'Target.getTargets');
  const gate = fake.request('Target.getTargets');
  const queued = fake.request('Runtime.evaluate', { expression: '1' }, sessionId);
  fake.emit({ method: 'Target.detachedFromTarget', params: { sessionId, targetId: 'page-1' } });
  fake.release();
  await gate;
  await queued;
  assert.equal(
    fake.sent.some((entry) => entry.method === 'Runtime.evaluate' && entry.sessionId === sessionId),
    true,
    'the adapter alone still sends a command queued before the detach'
  );
});

for (const marker of [undefined, 1])
  test(`extension sessions: the frames lease reaches the extension only with its marker (${marker ?? 'absent'})`, {
    timeout: 30000,
  }, async (t) => {
    const calls = [];
    const cdp = {
      ...(marker && { framesLease: marker }),
      on: () => () => {},
      send(...args) {
        calls.push(args);
        return Promise.resolve({});
      },
    };
    const connection = stockConnection(cdp, EVERY);
    t.after(() => connection.close());
    const answers = [];
    connection.onmessage = (text) => answers.push(JSON.parse(text));
    const lease = { framesRevision: 4, rootLoaderId: 'loader' };
    connection.send(
      JSON.stringify({ id: 1, method: 'Page.captureScreenshot', framesLease: lease })
    );
    connection.send(JSON.stringify({ id: 2, method: 'Page.captureScreenshot' }));
    for (let i = 0; i < 50 && answers.length < 2; i++) await new Promise(setImmediate);
    assert.deepEqual(
      answers.map((m) => m.id),
      [1, 2]
    );
    const shots = calls.filter(([method]) => method === 'Page.captureScreenshot');
    assert.deepEqual(
      shots.map((args) => args.length),
      marker ? [4, 3] : [3, 3]
    );
    if (marker) assert.deepEqual(shots[0][3], lease);
  });
