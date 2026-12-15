import assert from 'node:assert/strict';
import test from 'node:test';
import { browserHook } from '../../src/seed/cdp.js';
import { flush, ordinary, plainFrame, protectedOrigin } from './guard-ordering-fixture.mjs';
import { ownerSnapshot, treeDocument } from './guard-owner-snapshot.mjs';

const id = '41';
const root = { ...plainFrame(id), loaderId: 'book' };
const child = { ...plainFrame('note', id), loaderId: 'margin' };
const expected = { framesRevision: 30, rootLoaderId: 'book' };
const list = () => ({
  version: 2,
  revision: 30,
  rootFrameId: id,
  rootLoaderId: 'book',
  frames: [{ frameId: 0, parentFrameId: -1, kind: 'ordinary' }],
  localFrames: [id],
  remoteOwners: [],
});

async function setup(t, options = {}) {
  const events = new Set();
  const stamps = new WeakMap();
  const sent = [];
  const fences = [];
  const shown = [];
  const replies = new Map();
  const location = Promise.withResolvers();
  const final = Promise.withResolvers();
  const tree = { frame: { ...root }, childFrames: [{ frame: child }] };
  if (options.noLoader) delete tree.frame.loaderId;
  const info = { targetId: id, type: 'page', url: ordinary };
  let next = 0;
  let attaches = 0;
  let moved;
  let enabled = false;
  const host = {
    arrivals: options.marker ?? 1,
    async enableArrivals() {
      if (options.optOut) throw new Error('fixture capability unavailable');
      enabled = true;
    },
    arrival: (message) => stamps.get(message),
    onMoved(listener) {
      moved = listener;
      return () => {
        moved = undefined;
      };
    },
    async fence(tab, input) {
      fences.push({ tab, input });
      if (input.since === undefined)
        return options.opening?.promise ?? { ...expected, ingress: 40 };
      return final.promise;
    },
    on(listener) {
      events.add(listener);
      return () => events.delete(listener);
    },
    async send(method, params = {}, sessionId) {
      sent.push({ method, params, sessionId });
      if (method === 'Target.getTargetInfo')
        return {
          targetInfo: {
            ...info,
            ...(options.changedTarget && !tree.childFrames.length ? { type: 'iframe' } : {}),
          },
        };
      if (method === 'Target.getTargets') return { targetInfos: [{ ...info }] };
      if (method === 'Target.attachToTarget') return { sessionId: `session-${++attaches}` };
      if (method === 'Page.getFrameTree') return { frameTree: structuredClone(tree) };
      if (method === 'DOMSnapshot.captureSnapshot')
        return ownerSnapshot(
          options.badOwners && !tree.childFrames.length
            ? {
                nodeName: '#document',
                documentURL: ordinary,
                children: [{ nodeName: 'IFRAME', backendNodeId: 22 }],
              }
            : treeDocument(tree),
          id
        );
      if (method === 'Runtime.evaluate' && params.uniqueContextId === 'book-world')
        return { result: { type: 'string', value: ordinary } };
      if (method === 'Runtime.evaluate' && params.uniqueContextId === 'margin-world')
        return location.promise;
      return {};
    },
  };
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'sliccExtension');
  Object.defineProperty(globalThis, 'sliccExtension', {
    configurable: true,
    value: {
      version: '7.20.0',
      cdp: host,
      frames: async () => {
        if (options.unsettled) throw new Error('fixture inventory unsettled');
        return options.inventory ?? list();
      },
    },
  });
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'sliccExtension', previous);
    else delete globalThis.sliccExtension;
  });
  const connection = await browserHook(undefined, undefined, [protectedOrigin])({
    runtime: 'extension',
  });
  t.after(() => connection.close());
  connection.onmessage = (text) => {
    const m = JSON.parse(text);
    shown.push(m);
    replies.get(m.id)?.(m);
    replies.delete(m.id);
  };
  function send(method, params, sessionId) {
    const id = ++next;
    const reply = new Promise((resolve) => replies.set(id, resolve));
    connection.send(JSON.stringify({ id, method, params, sessionId }));
    return reply;
  }
  function emit(method, params, sessionId, stamp) {
    const m = { method, params, sessionId };
    if (stamp) stamps.set(m, stamp);
    for (const notify of events) notify(m);
    return m;
  }
  const { result, error } = await send('Target.attachToTarget', { targetId: id, flatten: true });
  assert.equal(error, undefined);
  const session = result.sessionId;
  assert.equal((await send('Runtime.enable', {}, session)).error, undefined);
  assert.equal(
    (await send('Fetch.enable', { patterns: [{ urlPattern: '*style*' }] }, session)).error,
    undefined
  );
  await flush();
  emit(
    'Runtime.executionContextCreated',
    {
      context: {
        id: 1,
        uniqueId: 'book-world',
        origin: new URL(ordinary).origin,
        auxData: { type: 'default', isDefault: true, frameId: id },
      },
    },
    session
  );
  await flush();
  emit(
    'Runtime.executionContextCreated',
    {
      context: {
        id: 2,
        uniqueId: 'margin-world',
        origin: new URL(ordinary).origin,
        auxData: { type: 'default', isDefault: true, frameId: child.id },
      },
    },
    session
  );
  await flush();
  assert.ok(sent.some((m) => m.params?.uniqueContextId === 'margin-world'));
  tree.childFrames = [];
  if (options.movedLoader) tree.frame.loaderId = 'other';
  if (options.cleared) emit('Runtime.executionContextsCleared', {}, session);
  else emit('Runtime.executionContextDestroyed', { executionContextId: 2 }, session);
  location.reject(new Error('retired fixture world'));
  await flush();
  return {
    session,
    sent,
    shown,
    fences,
    final,
    enabled,
    send,
    emit,
    move: () => moved?.({ tabId: Number(id), framesRevision: 31, ingress: 60, lost: false }),
    pause(requestId, stamp) {
      return emit(
        'Fetch.requestPaused',
        {
          requestId,
          frameId: id,
          resourceType: 'Stylesheet',
          request: { url: `${ordinary}/style.css` },
        },
        session,
        stamp
      );
    },
    disposition(requestId) {
      return sent.filter((m) => m.params?.requestId === requestId).map((m) => m.method);
    },
  };
}

const fresh = { ...expected, ingress: 50, fresh: true };

test('only a fresh client pause after complete placement of the surviving ordinary document reaches its owner', {
  timeout: 5000,
}, async (t) => {
  const row = await setup(t);
  for (const [label, stamp] of [
    ['before', { ...fresh, ingress: 39 }],
    ['buffered', { ...fresh, fresh: false }],
    ['unstamped', undefined],
  ]) {
    row.pause(label, stamp);
    await flush();
    assert.deepEqual(row.disposition(label), ['Fetch.failRequest']);
  }
  const m = row.pause('future', fresh);
  await flush();
  assert.deepEqual(
    row.shown.filter((m) => m.method === 'Fetch.requestPaused'),
    []
  );
  row.final.resolve({ ...expected, ingress: 58 });
  await flush();
  assert.deepEqual(
    row.shown.filter((m) => m.method === 'Fetch.requestPaused'),
    [m]
  );
  assert.deepEqual(row.disposition('future'), []);
  assert.deepEqual(row.fences, [
    { tab: 41, input: expected },
    { tab: 41, input: { ...expected, since: 40 } },
  ]);
  assert.ok(row.enabled);
  row.emit(
    'Network.requestWillBeSent',
    { requestId: 'unproved-network', frameId: id, request: { url: ordinary } },
    row.session,
    { ...fresh, ingress: 59 }
  );
  await flush();
  assert.ok(!row.shown.some((m) => m.params?.requestId === 'unproved-network'));
  assert.equal(
    (await row.send('Fetch.continueRequest', { requestId: 'future' }, row.session)).error,
    undefined
  );
});

test('clearing contexts still requires an independent root proof and both fences', {
  timeout: 5000,
}, async (t) => {
  const row = await setup(t, { cleared: true });
  const m = row.pause('style', fresh);
  await flush();
  assert.deepEqual(row.fences, [
    { tab: 41, input: expected },
    { tab: 41, input: { ...expected, since: 40 } },
  ]);
  row.final.resolve({ ...expected, ingress: 60 });
  await flush();
  assert.deepEqual(
    row.shown.filter((item) => item.method === 'Fetch.requestPaused'),
    [m]
  );
});

test('a pause received before the opening fence is never replayed', {
  timeout: 5000,
}, async (t) => {
  const opening = Promise.withResolvers();
  const row = await setup(t, { opening });
  row.pause('before-proof', fresh);
  await flush();
  assert.deepEqual(row.disposition('before-proof'), ['Fetch.failRequest']);
  opening.resolve({ ...expected, ingress: 55 });
  await flush();
  row.pause('after-proof', { ...fresh, ingress: 60 });
  await flush();
  row.final.resolve({ ...expected, ingress: 65 });
  await flush();
  assert.deepEqual(
    row.shown.filter((m) => m.method === 'Fetch.requestPaused').map((m) => m.params.requestId),
    ['after-proof']
  );
});

for (const [label, options] of [
  ['absent capability', { marker: 0 }],
  ['refused negotiation', { optOut: true }],
  ['missing root loader', { noLoader: true }],
  ['unsettled inventory', { unsettled: true }],
  ['changed target identity', { changedTarget: true }],
  ['mixed inventory', { inventory: { ...list(), frames: [{ kind: 'protected' }] } }],
  ['different current loader', { movedLoader: true }],
  ['unplaced owner', { badOwners: true }],
])
  test(`no child recovery from ${label}`, { timeout: 5000 }, async (t) => {
    const row = await setup(t, options);
    row.pause('style', fresh);
    await flush();
    assert.deepEqual(row.fences, []);
    assert.deepEqual(row.disposition('style'), ['Fetch.failRequest']);
    assert.ok(!row.shown.some((m) => m.method === 'Fetch.requestPaused'));
  });

for (const state of [
  'moved',
  'refused',
  'old final',
  'local revision',
  'different stamped revision',
  'registration lost',
])
  test(`a queued client pause remains withheld on ${state}`, { timeout: 5000 }, async (t) => {
    const row = await setup(t);
    row.pause('style', fresh);
    await flush();
    assert.equal(row.fences.length, 2);
    if (state === 'moved') row.move();
    if (state === 'different stamped revision')
      row.emit('Page.lifecycleEvent', {}, row.session, { ...fresh, framesRevision: 31 });
    if (state === 'registration lost') {
      void row.send('Fetch.disable', {}, row.session);
      await flush();
      assert.ok(row.sent.some((m) => m.method === 'Fetch.disable'));
    }
    if (state === 'local revision')
      row.emit('Page.frameStartedLoading', { frameId: id }, row.session);
    if (state === 'refused') row.final.reject(new Error('fixture placement changed'));
    else row.final.resolve({ ...expected, ingress: state === 'old final' ? 45 : 58 });
    await flush();
    assert.deepEqual(row.disposition('style'), [
      state === 'registration lost' ? 'Fetch.continueRequest' : 'Fetch.failRequest',
    ]);
    assert.ok(!row.shown.some((m) => m.method === 'Fetch.requestPaused'));
  });
