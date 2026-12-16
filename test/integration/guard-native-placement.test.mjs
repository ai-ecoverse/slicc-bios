import assert from 'node:assert/strict';
import test from 'node:test';
import { browserControl, browserOpener } from '../../src/seed/cdp.js';
import { answerLink, cdpConnection, device, linkExit, offerLink } from '../../src/seed/link.js';
import { FakePeer } from './fake-peer.mjs';
import { noticeOwner } from './guard-notice-fixture.mjs';
import { flush, ordinary, plainFrame } from './guard-ordering-fixture.mjs';

const nonce = '17'.repeat(16);
const enc = new TextEncoder();
const dec = new TextDecoder();
function wire(info = { placement: 1, nonce }) {
  const queue = [],
    sent = [];
  let wake,
    ended = false,
    gen = 0n,
    seq = 0n;
  const channel = {
    info,
    channel: { ordered: true, maxRetransmits: null, maxPacketLifeTime: null },
    async read() {
      if (!ended && !queue.length) await new Promise((r) => (wake = r));
      return queue.shift() ?? null;
    },
    write(bytes) {
      sent.push(JSON.parse(dec.decode(bytes.subarray(4))));
      channel.answer?.(sent.at(-1));
    },
    closeWrite() {
      channel.close();
    },
    close() {
      ended = true;
      wake?.();
    },
  };
  function post(message, overrides = {}) {
    const data = message && enc.encode(JSON.stringify(message));
    const extended = channel.info.placement === 1;
    const header = extended ? (data ? 35 : 33) : 0;
    const bytes = new Uint8Array(4 + header + (data?.length ?? 0)),
      view = new DataView(bytes.buffer);
    view.setUint32(0, bytes.length - 4);
    if (extended) {
      bytes[4] = overrides.kind ?? (data ? 1 : 2);
      bytes.fill(overrides.nonceByte ?? 0x17, 5, 21);
      if (!data) gen++;
      view.setBigUint64(21, overrides.gen ?? gen);
      view.setBigUint64(29, overrides.seq ?? ++seq);
      if (data) {
        bytes[37] = overrides.status ?? 1;
        bytes[38] = overrides.flags ?? 1;
      }
    }
    if (data) bytes.set(data, 4 + header);
    queue.push(bytes);
    wake?.();
  }
  return { channel, sent, post };
}

async function row(t, options = {}) {
  const protocol = wire({}),
    { channel, sent, post } = protocol;
  const opened = [],
    delivered = [],
    pending = new Map();
  const targetId = 'reader',
    root = { ...plainFrame(targetId), loaderId: 'page-doc' },
    child = { ...plainFrame('margin', targetId), loaderId: 'margin-doc' };
  const info = { type: 'page', targetId, url: ordinary };
  let next = 0,
    removed = false,
    world,
    w1,
    reads = 0;
  const tree = () => ({ frame: { ...root }, childFrames: removed ? [] : [{ frame: child }] });
  const doc = () => ({
    nodeName: '#document',
    documentURL: ordinary,
    childNodeCount: options.partial && removed ? 2 : 1,
    children: [
      {
        nodeName: removed && !options.unknownOwner ? 'HTML' : 'IFRAME',
        ...(removed ? {} : { frameId: 'margin', contentDocument: { documentURL: ordinary } }),
      },
    ],
  });
  const reply = (m, value, receipt) =>
    post({ id: m.id, sessionId: m.sessionId, result: value }, receipt);
  channel.answer = (m) => {
    const { method, id, params = {}, sessionId } = m;
    if (method === 'Target.attachToTarget')
      return reply(m, { sessionId: id >= 2 ** 30 ? 'guard' : 'reader-client' });
    if (method === 'Target.getTargetInfo')
      return reply(m, { targetInfo: info }, options.unboundTarget && removed ? { status: 3 } : {});
    if (method === 'Target.getTargets') return reply(m, { targetInfos: [info] });
    if (method === 'Page.getFrameTree') {
      if (removed) {
        reads++;
        if (options.learn && reads === 1) {
          post(null);
          return reply(m, { frameTree: tree() }, { status: 2 });
        }
        if (reads === (options.learn ? 4 : 3)) {
          w1 = m;
          return;
        }
      }
      return reply(
        m,
        { frameTree: tree() },
        removed && reads === 2 && options.badOpening ? { status: 2 } : {}
      );
    }
    if (method === 'DOM.getDocument')
      return reply(m, { root: doc() }, removed && options.projected ? { flags: 0 } : {});
    if (method === 'Runtime.evaluate' && params.uniqueContextId === 'retired') {
      world = m;
      return;
    }
    if (method === 'Page.getNavigationHistory')
      return reply(m, { currentIndex: 0, entries: [{ id: 1, url: ordinary }] });
    reply(m, {});
  };
  const peer = { caps: ['cdp'], version: options.version ?? '2.0.0' };
  const exit = linkExit(
    {
      peer: () => peer,
      open: async (meta) => {
        opened.push(meta);
        if (meta.placement === 1 && !options.legacy) channel.info = { placement: 1, nonce };
        return channel;
      },
    },
    { browsers: () => [{ id: 'book', seven: true }], changed: options.changed }
  );
  const links = () => ({
    links: new Map([['fixture', { label: 'reader', mode: 'local', peer, exit }]]),
  });
  const conn = await browserControl({ links }).hook({ runtime: 'reader/book' });
  t.after(() => conn.close());
  conn.onmessage = (text) => {
    const m = JSON.parse(text);
    delivered.push(m);
    pending.get(m.id)?.(m);
    pending.delete(m.id);
  };
  function send(method, params, sessionId) {
    const id = ++next;
    const answer = new Promise((r) => pending.set(id, r));
    conn.send(JSON.stringify({ method, params, sessionId, id }));
    return answer;
  }
  const attach = await send('Target.attachToTarget', { targetId, flatten: true });
  assert.equal(attach.error, undefined);
  const session = attach.result.sessionId;
  assert.equal((await send('Runtime.enable', {}, session)).error, undefined);
  assert.equal(
    (
      await send(
        'Fetch.enable',
        { patterns: options.patterns ?? [{ urlPattern: '*style*' }] },
        session
      )
    ).error,
    undefined
  );
  post({
    method: 'Runtime.executionContextCreated',
    sessionId: session,
    params: {
      context: {
        id: 2,
        uniqueId: 'retired',
        origin: new URL(ordinary).origin,
        auxData: { frameId: 'margin', type: 'default', isDefault: true },
      },
    },
  });
  await flush();
  assert.ok(world, 'the child location check is outstanding');
  if (options.ordinary) {
    post({
      method: 'Fetch.requestPaused',
      sessionId: session,
      params: {
        requestId: 'normal',
        resourceType: 'Stylesheet',
        frameId: targetId,
        request: { url: ordinary },
      },
    });
    post({ id: world.id, sessionId: session, result: { result: { value: ordinary } } });
    await flush();
    return { delivered, sent };
  }
  removed = true;
  post(
    {
      method: options.cleared
        ? 'Runtime.executionContextsCleared'
        : 'Runtime.executionContextDestroyed',
      sessionId: session,
      params: { executionContextId: 2 },
    },
    { status: 2 }
  );
  post(
    { id: world.id, sessionId: session, error: { code: -32000, message: 'fixture child gone' } },
    { status: 2 }
  );
  await flush();
  return {
    opened,
    delivered,
    sent,
    send,
    session,
    post,
    links,
    tree,
    get reads() {
      return reads;
    },
    pause(name, receipt) {
      const m = {
        method: 'Fetch.requestPaused',
        sessionId: session,
        params: {
          requestId: name,
          frameId: targetId,
          resourceType: 'Stylesheet',
          request: { url: 'https://ordinary.invalid/style' },
        },
      };
      post(m, receipt);
      return m;
    },
    finish(receipt) {
      if (w1) reply(w1, { frameTree: tree() }, receipt);
    },
    get finalSession() {
      return w1?.sessionId;
    },
    terminal: (name) => sent.filter((m) => m.params?.requestId === name).map((m) => m.method),
  };
}

for (const learn of [false, true])
  test(`a new native owner pause requires a complete ordinary proof on its own OPEN${learn ? ' after discarding a moved attempt' : ''}`, {
    timeout: 5000,
  }, async (t) => {
    const r = await row(t, { learn, cleared: learn });
    r.pause('held', { status: 2 });
    await flush();
    assert.deepEqual(r.terminal('held'), ['Fetch.failRequest']);
    const event = r.pause('future');
    await flush();
    assert.deepEqual(
      r.delivered.filter((m) => m.method === 'Fetch.requestPaused'),
      []
    );
    r.finish();
    await flush();
    assert.deepEqual(
      r.delivered.filter((m) => m.method === 'Fetch.requestPaused'),
      [event]
    );
    assert.deepEqual(r.terminal('future'), []);
    assert.equal(r.finalSession, 'guard');
    assert.deepEqual(r.opened, [{ kind: 'cdp', browser: 'book', placement: 1 }]);
    assert.equal(
      (await r.send('Fetch.continueRequest', { requestId: 'future' }, r.session)).error,
      undefined
    );
  });

for (const state of [
  'legacy',
  'projected',
  'badOpening',
  'unknownOwner',
  'partial',
  'unboundTarget',
  'registration lost',
  'lateEvent',
  'between',
  'lateFinal',
  'replaced',
])
  test(`native proof does not admit a pause on ${state}`, { timeout: 5000 }, async (t) => {
    const r = await row(t, { [state]: true });
    r.pause('style', state === 'lateEvent' ? { status: 2 } : {});
    await flush();
    if (['between', 'lateFinal', 'replaced', 'registration lost'].includes(state)) {
      if (state === 'registration lost') {
        void r.send('Fetch.disable', {}, r.session);
        await flush();
        assert.ok(r.sent.some((m) => m.method === 'Fetch.disable'));
      }
      if (state === 'between') r.post(null);
      if (state === 'replaced')
        r.post({
          method: 'Page.frameStartedLoading',
          sessionId: r.session,
          params: { frameId: 'reader' },
        });
      r.finish(state === 'lateFinal' ? { status: 2 } : {});
      await flush();
    }
    assert.deepEqual(r.terminal('style'), [
      state === 'registration lost' ? 'Fetch.continueRequest' : 'Fetch.failRequest',
    ]);
    assert.ok(!r.delivered.some((m) => m.method === 'Fetch.requestPaused'));
  });

const callback = 'http://app-return.test/complete';
const federated = 'http://federated.test/confirm';
const documents = [{ urlPattern: '*', resourceType: 'Document', requestStage: 'Request' }];
const returns = [{ urlPattern: `${callback}*`, requestStage: 'Request' }];

for (const [version, legacy, url, patterns, advice] of [
  ['1.92.2', true, federated, documents, true],
  ['1.92.2', true, callback, returns, true],
  ['1.94.0', true, federated, documents, false],
  ['1.92.2', false, callback, returns, false],
])
  test(`an unverified root GET to ${url} on a modeled ${version} ${legacy ? 'plain' : 'placement'} OPEN is refused; update advice: ${advice}`, {
    timeout: 5000,
  }, async (t) => {
    const { notices } = noticeOwner(t);
    let changes = 0;
    const r = await row(t, { version, legacy, patterns, changed: () => changes++ });
    const note = () => device(r.links().links.get('fixture')).note;
    assert.equal(note(), undefined, 'no advice on attachment');
    r.post(
      {
        method: 'Fetch.requestPaused',
        sessionId: r.session,
        params: {
          requestId: 'pause',
          frameId: 'reader',
          resourceType: 'Document',
          request: { url, method: 'GET' },
        },
      },
      { status: 2 }
    );
    await flush();
    assert.deepEqual(r.terminal('pause'), ['Fetch.failRequest']);
    assert.ok(!r.delivered.some((m) => m.method === 'Fetch.requestPaused'));
    assert.ok((await r.send('Fetch.continueRequest', { requestId: 'pause' }, r.session)).error);
    assert.deepEqual(r.terminal('pause'), ['Fetch.failRequest']);
    assert.equal(changes, Number(advice));
    const reason = advice ? 'legacy-link' : 'failed-proof';
    const update =
      'Update the SLICC app, or use slicc CLI 1.94.0 or later, then reconnect and retry.';
    assert.equal(
      notices.list()[0]?.body,
      `Seven’s guard blocked navigation to ${new URL(url).hostname} (${reason}).${advice ? ` ${update}` : ''}`
    );
    assert.equal(
      note(),
      advice ? `Seven could not verify a page request on this browser link. ${update}` : undefined
    );
  });

test('a modeled 1.94.0 consumer can answer its own callback after the final placement check', {
  timeout: 5000,
}, async (t) => {
  const r = await row(t, { version: '1.94.0', patterns: returns });
  const event = {
    method: 'Fetch.requestPaused',
    sessionId: r.session,
    params: {
      requestId: 'return',
      frameId: 'reader',
      resourceType: 'Document',
      request: { method: 'GET', url: callback },
    },
  };
  const offers = () => r.delivered.filter((m) => m.method === event.method);
  r.post(event);
  await flush();
  assert.deepEqual(offers(), []);
  assert.equal(r.finalSession, 'guard');
  r.finish();
  await flush();
  assert.deepEqual(offers(), [event]);
  assert.deepEqual(r.terminal('return'), []);
  assert.equal(
    (await r.send('Fetch.fulfillRequest', { requestId: 'return', responseCode: 204 }, r.session))
      .error,
    undefined
  );
  assert.deepEqual(r.terminal('return'), ['Fetch.fulfillRequest']);
  assert.equal(device(r.links().links.get('fixture')).note, undefined);
});

test('a proved ordinary subscription still receives its ordinary pause without revalidation', {
  timeout: 5000,
}, async (t) => {
  const r = await row(t, { ordinary: true });
  assert.ok(
    r.delivered.some((m) => m.method === 'Fetch.requestPaused' && m.params.requestId === 'normal')
  );
  assert.ok(!r.sent.some((m) => m.params?.requestId === 'normal'));
});

test('two OPENs on one ordered link receive only their own channel’s answers', {
  timeout: 5000,
}, async (t) => {
  const left = new FakePeer(),
    right = new FakePeer();
  left.pair(right);
  const node = answerLink({
    pc: right,
    send: (m) => void page.receive(m),
    hello: () => ({}),
    accept: (meta) => ({
      handle: (s) => {
        s.accepted({ name: meta.name });
        return s.closeWrite();
      },
    }),
  });
  const page = offerLink({ pc: left, send: (m) => void node.receive(m), hello: () => ({}) });
  t.after(() => page.session.close('done'));
  await page.session.ready;
  const [a, b] = await Promise.all(
    ['a', 'b'].map((name) => page.session.open({ kind: 'sample', name }))
  );
  assert.deepEqual([a.info, b.info], [{ name: 'a' }, { name: 'b' }]);
  assert.notEqual(a.channel, b.channel);
});

test('plain browser opener never requests placement', async (t) => {
  const seen = [],
    w = wire({});
  const peer = { caps: ['cdp'], version: '2.0.0' };
  const exit = linkExit(
    {
      peer: () => peer,
      open: async (meta) => {
        seen.push(meta);
        return w.channel;
      },
    },
    { browsers: () => [{ id: 'book' }] }
  );
  const conn = await browserOpener(
    () => ({ links: new Map([['id', { label: 'reader', peer, exit }]]) }),
    { runtime: 'reader/book' }
  )();
  t.after(() => conn.close());
  assert.deepEqual(seen, [{ kind: 'cdp', browser: 'book' }]);
});

for (const [label, overrides] of [
  ['other OPEN', { nonceByte: 0x24 }],
  ['gap', { seq: 3n }],
  ['generation without barrier', { gen: 1n }],
  ['unknown status', { status: 4 }],
  ['unknown flags', { flags: 2 }],
  ['unknown kind', { kind: 4 }],
])
  test(`a placement stream closes without delivery on ${label}`, { timeout: 5000 }, async () => {
    const w = wire(),
      conn = cdpConnection(w.channel, true),
      seen = [];
    conn.onmessage = (m) => seen.push(m);
    const close = new Promise((r) => (conn.onclose = r));
    w.post({ method: 'Page.loadEventFired', params: {} }, overrides);
    assert.match(await close, /EPROTO/);
    assert.deepEqual(seen, []);
  });

test('negotiated placement refuses unordered, partially reliable and unknown channels at OPEN', () => {
  for (const attributes of [
    undefined,
    {},
    { ordered: false, maxRetransmits: null, maxPacketLifeTime: null },
    { ordered: true, maxRetransmits: 0, maxPacketLifeTime: null },
    { ordered: true, maxRetransmits: null, maxPacketLifeTime: 500 },
  ]) {
    const { channel: stream } = wire();
    stream.channel = attributes;
    assert.throws(
      () => cdpConnection(stream, true),
      /EPROTO: CDP placement requires an ordered, reliable channel/
    );
  }
});

for (const info of [
  { placement: 2, nonce },
  { placement: 1, nonce: 'incomplete' },
])
  test(`invalid negotiated OPEN ${info.placement} is not interpreted as plain CDP`, () => {
    assert.throws(() => cdpConnection(wire(info).channel, true), /EPROTO/);
  });
