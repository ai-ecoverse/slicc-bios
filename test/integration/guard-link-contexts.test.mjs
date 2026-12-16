import assert from 'node:assert/strict';
import { test } from 'node:test';
import { run as pinnedRun } from '@ai-ecoverse/slicc-browsers/guard-runner';
import { memoryLink } from './fixtures/link-context/paired-memory.mjs';
import { linkContexts, OWNER_EXIT } from './guard-link-contexts.mjs';
import { run } from './guard-link-runner.mjs';

function host({ contextless = false } = {}) {
  const ids = new Map([['existing', 'other']]);
  const calls = [];
  const pages = new Map(),
    sessions = new Map(),
    pageReads = [];
  let serial = 0,
    attached = 0,
    created = 0;
  const socket = (name) => ({
    events: [],
    close() {
      calls.push([name, 'close']);
      for (const [id, entry] of sessions) if (entry.owner === name) sessions.delete(id);
    },
    async send(method, params, session) {
      calls.push([name, method, params, session]);
      if (contextless)
        assert.ok(
          !method.includes('BrowserContext'),
          'no context operation on the contextless fixture'
        );
      switch (method) {
        case 'Target.getBrowserContexts':
          assert.equal(name, 'reader');
          return { browserContextIds: [...ids.keys()], defaultBrowserContextId: 'default' };
        case 'Target.createBrowserContext': {
          const id = 'context-' + ++serial;
          ids.set(id, name);
          return { browserContextId: id };
        }
        case 'Target.disposeBrowserContext':
          assert.equal(ids.get(params.browserContextId), name);
          ids.delete(params.browserContextId);
          return {};
        case 'Target.createTarget': {
          assert.equal(params.url, 'about:blank');
          if (contextless) assert.ok(!Object.hasOwn(params, 'browserContextId'));
          else assert.equal(ids.get(params.browserContextId), name);
          const targetId = 'fixture-page-' + ++created;
          pages.set(targetId, params.browserContextId);
          return { targetId };
        }
        case 'Target.attachToTarget': {
          assert.ok(pages.has(params.targetId));
          const id = 'fixture-session-' + ++attached;
          sessions.set(id, { targetId: params.targetId, owner: name });
          return { sessionId: id };
        }
        case 'Target.getTargetInfo': {
          const targetId =
            session === undefined ? params.targetId : sessions.get(session)?.targetId;
          assert.ok(pages.has(targetId));
          const browserContextId = pages.get(targetId);
          if (!contextless) assert.ok(ids.has(browserContextId));
          if (session !== undefined) pageReads.push([name, session, targetId, browserContextId]);
          return {
            targetInfo: {
              targetId,
              browserContextId,
              attached: [...sessions.values()].some((entry) => entry.targetId === targetId),
            },
          };
        }
        case 'Target.detachFromTarget':
          assert.ok(sessions.delete(params.sessionId));
          return {};
        case 'Target.closeTarget':
          assert.ok(pages.delete(params.targetId));
          for (const [id, entry] of sessions)
            if (entry.targetId === params.targetId) sessions.delete(id);
          return {};
        case 'Page.enable':
        case 'Network.enable':
          return {};
        case 'Browser.getVersion':
          return { product: 'fixture' };
        default:
          throw new Error('unexpected fixture call: ' + method);
      }
    },
  });
  const exit = (name, exited) => {
    calls.push([name, 'exit']);
    for (const [id, owner] of ids)
      if (owner === name) {
        ids.delete(id);
        for (const [page, context] of pages) if (context === id) pages.delete(page);
      }
    return { exited };
  };
  return { ids, calls, socket, pages, pageReads, exit };
}

for (const failure of ['ambiguous create', 'ambiguous inventory', 'missing pre-list'])
  test('no adoption, retry or disposal on ' + failure, async () => {
    const h = host(),
      reader = h.socket('reader'),
      subject = h.socket('subject');
    const list = reader.send.bind(reader),
      create = subject.send.bind(subject);
    reader.send = async (method, params) => {
      const result = await list(method, params);
      if (failure === 'missing pre-list') return {};
      if (failure === 'ambiguous inventory' && h.ids.has('context-1'))
        result.browserContextIds.push('concurrent');
      return result;
    };
    subject.send = async (...args) => {
      const answer = await create(...args);
      if (failure === 'ambiguous create') throw new Error('fixture create timed out');
      return answer;
    };
    const leg = linkContexts(subject, reader);
    await assert.rejects(leg.seed(false), /timed out|new isolated browser context/);
    await leg.cleanup();
    assert.equal(
      h.calls.filter(([, method]) => method === 'Target.createBrowserContext').length,
      failure === 'missing pre-list' ? 0 : 1
    );
    assert.ok(!h.calls.some(([, method]) => method === 'Target.disposeBrowserContext'));
  });

test('extra measured and helper-created contexts retain their own creator and are not disposed twice', async () => {
  const h = host(),
    r = h.socket('reader'),
    s = h.socket('subject');
  const leg = linkContexts(s, r);
  const seed = await leg.seed(false);
  const { browserContextId: measured } = await leg.actor.send('Target.createBrowserContext', {});
  const { browserContextId: auxiliary } = await leg.reader.send('Target.createBrowserContext', {});
  await leg.actor.send('Target.disposeBrowserContext', { browserContextId: measured });
  await leg.cleanup();
  const disposals = h.calls
    .filter(([, m]) => m === 'Target.disposeBrowserContext')
    .map(([who, , p]) => [who, p.browserContextId]);
  assert.deepEqual(disposals, [
    ['subject', measured],
    ['subject', seed],
    ['reader', auxiliary],
  ]);
  assert.deepEqual([...h.ids], [['existing', 'other']]);
});

test('the verified context ID is retained across delayed fixture answers', async () => {
  const h = host(),
    reader = h.socket('reader'),
    subject = h.socket('subject');
  const raw = subject.send.bind(subject),
    list = reader.send.bind(reader);
  let created;
  subject.send = async (method, params, session) => {
    await Promise.resolve();
    const answer = await raw(method, params, session);
    if (method === 'Target.createBrowserContext') created = answer;
    return answer;
  };
  reader.send = async (...args) => {
    const answer = await list(...args);
    if (created) created.browserContextId = 'existing';
    return answer;
  };
  const leg = linkContexts(subject, reader);
  const params = await leg.actor.send('Target.createBrowserContext', {});
  assert.equal(params.browserContextId, 'context-1');
  const closing = leg.actor.send('Target.disposeBrowserContext', params);
  params.browserContextId = 'existing';
  await closing;
  await leg.cleanup();
  assert.deepEqual([...h.ids], [['existing', 'other']]);
});

for (const route of ['page', 'child', 'retired'])
  test(
    'non-root context commands retain their route and cannot enter fixture accounting: ' +
      JSON.stringify(route),
    async () => {
      const calls = [],
        refused = new Error('original route refusal');
      const params = { browserContextId: 'route-result', fixtureOption: true };
      const result = { browserContextId: 'route-result' };
      const socket = {
        async send(method, request, session) {
          calls.push([method, request, session]);
          assert.strictEqual(session, route);
          assert.strictEqual(request, params);
          if (method === 'Target.disposeBrowserContext') throw refused;
          return result;
        },
      };
      const reader = {
        async send() {
          assert.fail('no fixture inventory or disposal on the root reader');
        },
      };
      const leg = linkContexts(socket, reader);
      assert.strictEqual(
        await leg.actor.send('Target.createBrowserContext', params, route),
        result
      );
      await assert.rejects(
        leg.actor.send('Target.disposeBrowserContext', params, route),
        (err) => err === refused
      );
      await leg.cleanup();
      assert.equal(calls.length, 2);
      await assert.rejects(
        leg.actor.send('Target.disposeBrowserContext', {
          browserContextId: result.browserContextId,
        }),
        /fixture has no live owner/
      );
      await assert.rejects(leg.cleanup(), /fixture context ownership unresolved/);
      assert.equal(calls.length, 2, 'the unrelated route did not grant a browser-root disposal');
    }
  );

for (const route of ['', null, 0])
  test(
    'an invalid supplied context route never reaches a transport as root: ' + JSON.stringify(route),
    async () => {
      const delivered = [];
      const socket = {
        async send(...args) {
          delivered.push(args);
          return {};
        },
      };
      for (const method of ['Target.createBrowserContext', 'Target.disposeBrowserContext']) {
        const leg = linkContexts(socket, socket);
        await assert.rejects(
          leg.actor.send(method, {}, route),
          /fixture context route is invalid; request not sent/
        );
        await assert.rejects(leg.cleanup(), /fixture context route is invalid/);
      }
      assert.deepEqual(delivered, []);
    }
  );

test('a scoped reply naming an existing root context does not consume its owner record', async () => {
  const h = host(),
    reader = h.socket('reader'),
    subject = h.socket('subject');
  const raw = reader.send.bind(reader);
  const scoped = [];
  reader.send = (method, params, session) => {
    if (session === undefined) return raw(method, params, session);
    scoped.push([method, params, session]);
    return Promise.resolve({ route: session });
  };
  const leg = linkContexts(subject, reader);
  const id = await leg.seed(false);
  const request = { browserContextId: id };
  assert.deepEqual(await leg.reader.send('Target.disposeBrowserContext', request, 'child'), {
    route: 'child',
  });
  assert.deepEqual(scoped, [['Target.disposeBrowserContext', request, 'child']]);
  assert.equal(h.ids.get(id), 'subject');
  assert.equal(h.calls.filter(([, m]) => m === 'Target.disposeBrowserContext').length, 0);
  await leg.cleanup();
  assert.deepEqual(
    h.calls.filter(([, m]) => m === 'Target.disposeBrowserContext'),
    [['subject', 'Target.disposeBrowserContext', request, undefined]]
  );
  assert.deepEqual([...h.ids], [['existing', 'other']]);
});

test('a verified root request keeps its parameters and backend error; loss of cleanup proof is a fixture error', async () => {
  const h = host(),
    reader = h.socket('reader'),
    owner = h.socket('subject');
  const backend = new Error('backend parameter rejection');
  const raw = owner.send.bind(owner);
  const attempts = [];
  owner.send = (method, params, session) => {
    if (method !== 'Target.disposeBrowserContext') return raw(method, params, session);
    attempts.push([params, session]);
    return Promise.reject(backend);
  };
  const leg = linkContexts(owner, reader);
  const options = { disposeOnDetach: true };
  const { browserContextId } = await leg.actor.send('Target.createBrowserContext', options);
  const request = { browserContextId, fixtureOption: 'preserve' };
  await assert.rejects(
    leg.actor.send('Target.disposeBrowserContext', request),
    (err) => err === backend
  );
  assert.deepEqual(attempts, [[request, undefined]]);
  assert.deepEqual(h.calls.find(([, m]) => m === 'Target.createBrowserContext')[2], options);
  const sent = h.calls.length;
  await assert.rejects(
    leg.actor.send('Browser.getVersion', {}, 'other'),
    (err) =>
      err !== backend &&
      err.cause === backend &&
      /fixture context ownership unresolved/.test(err.message)
  );
  assert.equal(h.calls.length, sent);
  await assert.rejects(
    leg.cleanup(),
    (err) =>
      err !== backend &&
      err.cause === backend &&
      /fixture context ownership unresolved/.test(err.message)
  );
  assert.equal(attempts.length, 1);
});

for (const [afterExit, name] of [
  ['present', 'an ended owner remains an unmet cleanup on repeated checks; no observer disposal'],
  [
    'auto-removed',
    'an independently reaped fixture context is not an owner disposal acknowledgement',
  ],
  ['replaced', 'an ended owner cannot dispose the fixture generation now using the same ID'],
])
  test(name, async () => {
    const h = host(),
      subject = h.socket('subject'),
      reader = h.socket('reader');
    const close = subject.close.bind(subject);
    subject.close = () => {
      close();
      if (afterExit !== 'present') assert.equal(h.ids.delete(id), true);
      if (afterExit === 'replaced') h.ids.set(id, 'another owner');
    };
    const leg = linkContexts(subject, reader);
    const id = await leg.seed(false);
    await leg.actor.close();
    const check = () =>
      assert.rejects(
        leg.cleanup(),
        (e) =>
          /fixture context cleanup did not complete/.test(e.message) &&
          /context owner close was requested/.test(e.cause?.message)
      );
    await check();
    await check();
    assert.equal(
      h.ids.get(id),
      afterExit === 'present'
        ? 'subject'
        : afterExit === 'auto-removed'
          ? undefined
          : 'another owner'
    );
    assert.equal(h.calls.filter(([, m]) => m === 'Target.disposeBrowserContext').length, 0);
  });

for (const [message, category] of [
  [
    'vector transport closed before Target.disposeBrowserContext',
    'owner channel reported closed before disposal',
  ],
  [
    'vector transport closed awaiting Target.disposeBrowserContext',
    'owner channel reported closed awaiting disposal reply',
  ],
  ['decoy fixture detail', 'owner disposal unconfirmed'],
])
  test(
    'automatic cleanup preserves an unresolved owner result without retry: ' + category,
    async () => {
      const h = host(),
        owner = h.socket('subject'),
        reader = h.socket('reader');
      const raw = owner.send.bind(owner),
        cause = new Error(message);
      let attempts = 0;
      owner.send = (method, params, session) => {
        if (method !== 'Target.disposeBrowserContext') return raw(method, params, session);
        attempts++;
        return Promise.reject(cause);
      };
      const leg = linkContexts(owner, reader);
      const id = await leg.seed(false);
      const unconfirmed = (e) =>
        e.message === 'link fixture context cleanup did not complete: ' + category &&
        e.cause === cause;
      await assert.rejects(leg.cleanup(), unconfirmed);
      await assert.rejects(leg.cleanup(), unconfirmed);
      assert.equal(attempts, 1);
      assert.equal(h.ids.get(id), 'subject');
    }
  );

for (const [shape, result, confirmed] of [
  ['empty result', {}, true],
  ['absent result', undefined, false],
  ['nonempty object', { success: false }, false],
  ['nested envelope', { result: {} }, false],
  ['array', [], false],
])
  test('only an empty owner result acknowledges disposal: ' + shape, async () => {
    const h = host(),
      owner = h.socket('subject'),
      reader = h.socket('reader');
    const raw = owner.send.bind(owner),
      attempts = [];
    owner.send = (method, params, session) => {
      if (method !== 'Target.disposeBrowserContext') return raw(method, params, session);
      attempts.push(params.browserContextId);
      return Promise.resolve(result);
    };
    const leg = linkContexts(owner, reader);
    const id = await leg.seed(false);
    const received = await leg.actor.send('Target.disposeBrowserContext', { browserContextId: id });
    assert.strictEqual(received, result);
    for (const finish of [1, 2]) {
      if (confirmed) await leg.cleanup();
      else await assert.rejects(leg.cleanup(), /expected empty owner disposal result/);
      assert.deepEqual(attempts, [id], 'no second send at cleanup ' + finish);
    }
    assert.equal(h.ids.get(id), 'subject', 'a protocol reply alone does not prove backend removal');
    assert.ok(!h.calls.some(([, method]) => method === 'Target.disposeBrowserContext'));
  });

async function exitFixture(
  execute,
  capabilities,
  defaultContext = false,
  { id = 'fixture-owner-exit', exits = () => true } = {}
) {
  const h = host({ contextless: capabilities.browserContexts !== true || defaultContext }),
    reader = h.socket('reader');
  let clients = 0;
  const factory = ({ exclusiveLink }) => {
    const name = 'subject-' + ++clients;
    return memoryLink(
      (who) => (who === 'reader' ? reader : h.socket(name)),
      exclusiveLink,
      async () => h.exit(name, exits(name))
    );
  };
  const check = { result: 'read', path: 'ok', equals: true, observer: 'client' };
  const vector = {
    id,
    ...(defaultContext ? { defaultContext: true } : {}),
    kind: 'cdp',
    scope: 'any',
    targets: ['ordinary'],
    requires: ['clientExit'],
    setup: [{ page: 'tab', url: 'about:blank' }],
    trigger: [{ client: 'exit' }, { cdp: 'Target.getTargetInfo', session: 'page', as: 'read' }],
    control: { origin: 'ordinary', via: 'unguarded', expected: { read: true } },
    observe: { read: { check } },
    expected: { read: true },
    liveCheck: check,
  };
  const {
    results: [row],
  } = await execute(
    { vectors: [vector], variants: { prompt: 0 } },
    {
      clientFactory: factory,
      fixture: { log: async () => [] },
      capabilities,
      targets: { ordinary: 'https://ordinary.test' },
      rowTimeoutMs: 5000,
    }
  );
  return { h, row };
}

const CONTEXT_EXIT = { browserSession: true, browserContexts: true, clientExit: true };

test('both exit legs keep their own context on their own exclusive launch and retire it with a confirmed exit', {
  timeout: 8000,
}, async () => {
  const { h, row } = await exitFixture(run, CONTEXT_EXIT, false, { id: 'X1.after-exit' });
  assert.deepEqual([row.control, row.guarded, row.live], ['pass', 'pass', 'pass'], row.why);
  assert.deepEqual(row.errors, []);
  assert.deepEqual(row.observations, { control: { read: true }, guarded: { read: true } });
  assert.deepEqual(h.pageReads, [
    ['reader', 'fixture-session-2', 'fixture-page-1', 'context-1'],
    ['reader', 'fixture-session-4', 'fixture-page-2', 'context-2'],
  ]);
  assert.deepEqual(
    h.calls
      .filter(([, m]) => m === 'Target.createTarget')
      .map(([who, , p]) => [who, p.browserContextId]),
    [
      ['reader', 'context-1'],
      ['subject-2', 'context-2'],
    ]
  );
  assert.deepEqual(
    h.calls
      .filter(([, m]) => m === 'Target.createBrowserContext')
      .map(([who, , p]) => [who, p.disposeOnDetach]),
    [
      ['reader', false],
      ['subject-2', false],
    ]
  );
  assert.deepEqual(
    h.calls
      .filter(([, m]) => m === 'Target.disposeBrowserContext')
      .map(([who, , p]) => [who, p.browserContextId]),
    [['reader', 'context-1']]
  );
  assert.deepEqual(
    h.calls.filter(([, m]) => m === 'exit' || m === 'close').map(([who, m]) => [who, m]),
    [
      ['subject-1', 'exit'],
      ['subject-2', 'close'],
      ['subject-2', 'exit'],
    ]
  );
  assert.deepEqual([...h.ids], [['existing', 'other']]);
});

test('a context-enabled exit without an exclusive launch stops both legs at setup, before allocation', {
  timeout: 8000,
}, async () => {
  const { h, row } = await exitFixture(run, CONTEXT_EXIT);
  assert.deepEqual([row.control, row.guarded], ['fail', 'fail'], row.why);
  assert.deepEqual(row.errorLegs, ['control', 'guarded']);
  assert.deepEqual(
    row.errors,
    Array(2).fill('link fixture setup unmet: no isolated per-leg teardown for owner exit')
  );
  assert.ok(!h.calls.some(([, m]) => m === 'Target.createBrowserContext' || m === 'exit'));
  assert.deepEqual([...h.ids], [['existing', 'other']]);
});

for (const leg of ['control', 'guarded'])
  test(`an exit leg whose exclusive launch does not confirm its exit is a fixture error: ${leg}`, {
    timeout: 8000,
  }, async () => {
    const unconfirmed = leg === 'control' ? 'subject-1' : 'subject-2';
    const { h, row } = await exitFixture(run, CONTEXT_EXIT, false, {
      id: 'X1.after-exit',
      exits: (name) => name !== unconfirmed,
    });
    assert.equal(row[leg], 'fail', row.why);
    assert.deepEqual(row.errorLegs, [leg]);
    assert.deepEqual(row.errors, [
      'link fixture context cleanup did not complete: exclusive launch exit unconfirmed',
    ]);
    assert.equal(h.calls.filter(([who, m]) => who === unconfirmed && m === 'exit').length, 1);
    assert.deepEqual(
      h.calls
        .filter(([, m]) => m === 'Target.disposeBrowserContext')
        .map(([who, , p]) => [who, p.browserContextId]),
      [['reader', 'context-1']]
    );
  });

for (const [label, capabilities, defaultContext] of [
  [
    'without browserContexts',
    { browserSession: true, browserContexts: false, clientExit: true },
    false,
  ],
  [
    'declared default context',
    { browserSession: true, browserContexts: true, clientExit: true },
    true,
  ],
])
  test('an exit leg declared contextless from the outset keeps the pinned target lifecycle: ' +
    label, { timeout: 8000 }, async () => {
    const reference = await exitFixture(pinnedRun, capabilities, defaultContext);
    const { h, row } = await exitFixture(run, capabilities, defaultContext);
    for (const r of [reference.row, row]) {
      assert.deepEqual(
        [r.control, r.guarded, r.live],
        ['pass', 'pass', 'pass'],
        JSON.stringify(r.errors)
      );
      assert.deepEqual(r.errors, []);
      assert.deepEqual(r.observations, { control: { read: true }, guarded: { read: true } });
    }
    assert.deepEqual(h.calls, reference.h.calls);
    assert.ok(!h.calls.some(([, m]) => m.includes('BrowserContext')));
    assert.deepEqual(
      h.calls
        .filter(([, m]) => m === 'Target.createTarget')
        .map(([who, , p]) => [who, Object.hasOwn(p, 'browserContextId')]),
      [
        ['reader', false],
        ['subject-2', false],
      ]
    );
    assert.deepEqual(
      h.calls
        .filter(([, m]) => m === 'Target.detachFromTarget' || m === 'close')
        .map(([who, m]) => [who, m]),
      [
        ['reader', 'Target.detachFromTarget'],
        ['subject-2', 'close'],
      ]
    );
    assert.deepEqual(h.pageReads, [
      ['reader', 'fixture-session-2', 'fixture-page-1', undefined],
      ['reader', 'fixture-session-4', 'fixture-page-2', undefined],
    ]);
    assert.deepEqual(
      h.calls.filter(([, m]) => m === 'Target.closeTarget').map(([who, , p]) => [who, p.targetId]),
      [
        ['reader', 'fixture-page-1'],
        ['reader', 'fixture-page-2'],
      ]
    );
    assert.equal(h.pages.size, 0);
    assert.deepEqual([...h.ids], [['existing', 'other']]);
  });

test('a raw alias alone is not authority to persist an isolated context for exit', () => {
  const h = host(),
    reader = h.socket('reader'),
    alias = linkContexts(reader, reader);
  assert.throws(() => alias.requireExitFixture(false), /fixture setup unmet/);
  assert.throws(() => alias.requireExitFixture(true), /fixture setup unmet/);
  assert.throws(
    () => linkContexts(h.socket('subject'), reader).requireExitFixture(true),
    /fixture setup unmet/
  );
  const retiring = Object.assign(h.socket('reader'), { [OWNER_EXIT]: async () => true });
  const named = Object.assign(h.socket('subject'), { [OWNER_EXIT]: 'retire' });
  for (const [owner, observer] of [
    [retiring, retiring],
    [named, reader],
  ])
    assert.throws(() => linkContexts(owner, observer).requireExitFixture(false), /setup unmet/);
  assert.deepEqual(h.calls, []);
});

function exclusiveOwner(confirmed) {
  const h = host(),
    reader = h.socket('reader'),
    retired = [];
  const subject = Object.assign(h.socket('subject'), {
    [OWNER_EXIT]: async () => {
      retired.push(h.ids.size);
      return confirmed;
    },
  });
  return { h, reader, retired, leg: linkContexts(subject, reader) };
}

for (const confirmed of [true, false])
  test(`a guarded owner on an exclusive launch persists its context and retires it with the launch: ${confirmed ? 'exit confirmed' : 'exit unconfirmed'}`, async () => {
    const { h, retired, leg } = exclusiveOwner(confirmed);
    leg.requireExitFixture(false);
    const id = await leg.seed(false);
    assert.deepEqual(
      h.calls
        .filter(([, method]) => method === 'Target.createBrowserContext')
        .map(([who, , params]) => [who, params]),
      [['subject', { disposeOnDetach: false }]]
    );
    await leg.actor.close();
    for (const finish of [1, 2]) {
      if (confirmed) await leg.cleanup();
      else await assert.rejects(leg.cleanup(), /exclusive launch exit unconfirmed/);
      assert.deepEqual(retired, [2], 'one retirement per leg at cleanup ' + finish);
    }
    assert.equal(h.ids.get(id), 'subject');
    assert.ok(!h.calls.some(([, method]) => method === 'Target.disposeBrowserContext'));
  });

test('a guarded owner that never exited is disposed through itself before its launch retires', async () => {
  const { h, retired, leg } = exclusiveOwner(true);
  leg.requireExitFixture(false);
  const id = await leg.seed(false);
  await leg.cleanup();
  assert.deepEqual(retired, [1]);
  assert.deepEqual(
    h.calls
      .filter(([, method]) => method === 'Target.disposeBrowserContext')
      .map(([who, , params]) => [who, params.browserContextId]),
    [['subject', id]]
  );
  assert.equal(h.ids.has(id), false);
});
