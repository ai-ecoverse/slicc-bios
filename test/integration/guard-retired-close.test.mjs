import assert from 'node:assert/strict';
import { test } from 'node:test';
import { devtoolsConnection } from '../../src/seed/cdp.js';
import { guardProtected } from '../../src/seed/guard.js';
import { linkExit } from '../../src/seed/link.js';
import { eventually } from './bios.mjs';

const CLOSE = 'Target.closeTarget',
  DETACH = 'Target.detachFromTarget';
const failure = { code: -32000, message: 'fixture backend refused the command' };

async function adapter(route, dispatch) {
  if (route === 'devtools') {
    const socket = {
      send(text) {
        const command = JSON.parse(text);
        if (command.method !== 'Slicc.action') dispatch(command);
      },
      close() {},
    };
    const open = devtoolsConnection('inert:fixture', { socket: () => socket });
    socket.onopen();
    return { transport: await open, emit: (m) => socket.onmessage({ data: JSON.stringify(m) }) };
  }
  const input = [];
  let reader;
  const put = (bytes) => {
    if (!reader) return input.push(bytes);
    const wake = reader;
    reader = null;
    wake(bytes);
  };
  const stream = {
    read: () =>
      input.length
        ? Promise.resolve(input.shift())
        : new Promise((resolve) => {
            reader = resolve;
          }),
    async write(bytes) {
      assert.equal(new DataView(bytes.buffer, bytes.byteOffset, 4).getUint32(0), bytes.length - 4);
      dispatch(JSON.parse(new TextDecoder().decode(bytes.subarray(4))));
    },
    closeWrite: () => put(null),
  };
  const transport = await linkExit(
    {
      peer: () => ({ caps: ['cdp'], version: '1.81.0' }),
      open: async (meta) => {
        assert.deepEqual(meta, { kind: 'cdp', browser: 'fixture' });
        return stream;
      },
    },
    { id: 'fixture' }
  ).cdp('fixture');
  return {
    transport,
    emit(m) {
      const body = new TextEncoder().encode(JSON.stringify(m)),
        bytes = new Uint8Array(body.length + 4);
      new DataView(bytes.buffer).setUint32(0, body.length);
      bytes.set(body, 4);
      put(bytes);
    },
  };
}

async function connection(t, route) {
  const wire = [],
    received = [],
    owners = new Map(),
    gone = new Set(),
    closes = [],
    paused = new Set(),
    held = [];
  let gen = 0,
    seq = 0,
    reason,
    send;
  const info = (id) => ({
    targetId: id,
    type: 'page',
    url: 'https://ordinary.invalid/' + id,
    title: id,
  });
  const tree = (id) => ({
    frame: {
      id: 'root-' + id,
      loaderId: 'doc-' + id,
      url: info(id).url,
      securityOrigin: 'https://ordinary.invalid',
    },
  });
  const answer = (m, result, error) =>
    send({ id: m.id, sessionId: m.sessionId, ...(error ? { error } : { result }) });
  const { transport, emit } = await adapter(route, (m) => {
    wire.push(m);
    queueMicrotask(() => {
      const id = m.params?.targetId ?? owners.get(m.sessionId);
      if (paused.has(m.method)) {
        held.push(m);
        return;
      }
      if (m.method === CLOSE) {
        closes.push(m);
        return;
      }
      if (m.method === DETACH) {
        const s = m.params.sessionId;
        return gone.has(s) ? answer(m, null, failure) : answer(m, {});
      }
      if (m.method === 'Target.attachToTarget') {
        const sessionId = 'issued-' + ++gen;
        owners.set(sessionId, id);
        return answer(m, { sessionId });
      }
      if (m.method === 'Target.getTargetInfo') return answer(m, { targetInfo: info(id) });
      if (m.method === 'Target.getTargets')
        return answer(m, { targetInfos: ['page', 'neighbor'].map(info) });
      if (m.method === 'Page.getFrameTree') {
        return answer(m, { frameTree: tree(id) });
      }
      if (m.method === 'Page.getNavigationHistory')
        return answer(m, { currentIndex: 0, entries: [{ id: 1, url: info(id).url, title: id }] });
      if (m.method === 'DOM.getDocument')
        return answer(m, { root: { nodeId: 1, nodeName: '#document', children: [] } });
      if (m.method === 'DOMSnapshot.captureSnapshot')
        return answer(m, { documents: [], strings: [] });
      if (m.method === 'Browser.getVersion') return answer(m, { product: 'fixture' });
      return answer(m, {});
    });
  });
  send = emit;
  let inner;
  transport.captureGuard = (g) => {
    inner = g;
  };
  const client = guardProtected(
    transport,
    [],
    new Map(),
    route === 'link' ? { kind: 'link', version: '1.81.0' } : { kind: 'devtools' },
    undefined,
    { kind: 'device' }
  );
  client.onmessage = (txt) => received.push(JSON.parse(txt));
  client.onclose = (r) => {
    reason = r;
  };
  t.after(() => client.close());
  const request = (method, params = {}, sessionId) => {
    const id = ++seq;
    client.send(JSON.stringify({ id, method, params, sessionId }));
    return id;
  };
  const wait = (label, check) =>
    eventually(() => {
      const value = check();
      assert.ok(
        value,
        label + '; saw ' + wire.slice(-8).map((m) => m.method) + '; closed: ' + Boolean(reason)
      );
      return value;
    });
  const reply = (id) => received.find((m) => m.id === id);
  const cmd = async (...args) => {
    const id = request(...args);
    return wait('reply ' + id, () => reply(id));
  };
  const attach = async (id) => {
    const s = (await cmd('Target.attachToTarget', { targetId: id, flatten: true })).result
      ?.sessionId;
    assert.ok(s);
    const f = (await cmd('Page.getFrameTree', {}, s)).result?.frameTree.frame;
    assert.deepEqual(f, tree(id).frame);
    return s;
  };
  const destroy = (id, sessionId) =>
    emit({ method: 'Target.targetDestroyed', params: { targetId: id }, sessionId });
  const detached = (id, s) =>
    emit({ method: 'Target.detachedFromTarget', params: { targetId: id, sessionId: s } });
  return {
    wire,
    received,
    owners,
    gone,
    closes,
    paused,
    held,
    tree,
    info,
    emit,
    answer,
    inner,
    cmd,
    request,
    attach,
    reply,
    wait,
    destroy,
    detached,
    closed: () => reason,
  };
}

for (const route of ['devtools', 'link']) {
  for (const order of [
    'destroy before reply',
    'reply before destroy',
    'detach before destroy',
    'backend refusal',
  ])
    test(route + ' ordinary named target close: ' + order, { timeout: 10000 }, async (t) => {
      const c = await connection(t, route);
      const first = await c.attach('page'),
        neighbor = await c.attach('neighbor');
      const nav = c.inner.navs.get('page'),
        guardian = nav.session;
      assert.notEqual(first, guardian);
      assert.equal(c.owners.get(guardian), 'page');
      c.paused.add('Browser.getVersion');
      const unrelated = c.request('Browser.getVersion');
      const waiting = await c.wait('independent command on wire', () =>
        c.held.find((m) => m.id === unrelated)
      );
      const id = c.request(CLOSE, { targetId: 'page' });
      await c.wait('forwarded close', () => c.closes.length);
      const [m] = c.closes;
      assert.equal(m.id, id);
      if (order === 'backend refusal') c.answer(m, null, failure);
      else {
        if (order === 'reply before destroy') {
          c.answer(m, { success: true });
          await c.wait('real backend success', () => c.reply(id));
        }
        c.gone.add(guardian);
        if (order === 'detach before destroy') c.detached('page', guardian);
        c.destroy('page');
        if (order !== 'reply before destroy') {
          await c.wait('guard received destroy', () => c.inner.retiredTargets.has('page'));
          assert.equal(c.reply(id), undefined, 'destroy is not a close acknowledgement');
          c.answer(m, { success: true });
        }
        await c.wait('retirement started or detached', () => nav.release || nav.detached);
        await nav.release;
      }
      assert.equal(c.closed(), undefined, 'retiring this target must not disconnect the client');
      const actual = await c.wait('original close reply', () => c.reply(id));
      assert.deepEqual(
        actual,
        order === 'backend refusal' ? { id, error: failure } : { id, result: { success: true } }
      );
      assert.equal(c.received.filter((r) => r.id === id).length, 1);
      assert.equal(c.closes.length, 1);
      assert.equal(
        c.reply(unrelated),
        undefined,
        'an independent pending reply was not synthesized or refused'
      );
      c.paused.delete('Browser.getVersion');
      c.answer(waiting, { product: 'fixture-pending' });
      assert.equal(
        (await c.wait('independent backend answer', () => c.reply(unrelated))).result.product,
        'fixture-pending'
      );
      const other = (await c.cmd('Page.getFrameTree', {}, neighbor)).result?.frameTree.frame;
      assert.deepEqual(other, c.tree('neighbor').frame);
      assert.equal((await c.cmd('Browser.getVersion')).result?.product, 'fixture');
    });
  for (const uncertain of [
    'live guardian',
    'foreign target',
    'no own close',
    'different close session',
    'nested destruction',
    'backend rejected close',
    'other target generation',
    'reused guardian session',
    'no close answer',
    'wrong request id',
    'malformed success',
    'new guardian in flight',
    'private detach timed out',
  ])
    test(route + ' failed private detach stays fatal: ' + uncertain, {
      timeout: 18000,
    }, async (t) => {
      const c = await connection(t, route);
      const page = await c.attach('page');
      await c.attach('neighbor');
      const nav = c.inner.navs.get('page'),
        s = nav.session;
      c.gone.add(s);
      let close;
      if (uncertain !== 'no own close') {
        const target = uncertain === 'foreign target' ? 'neighbor' : 'page';
        const id = c.request(
          CLOSE,
          { targetId: target },
          uncertain === 'different close session' ? page : undefined
        );
        await c.wait('named close reached the backend', () => c.closes.length);
        close = c.closes[0];
        assert.equal(close.id, id);
      }
      if (uncertain === 'private detach timed out') c.paused.add(DETACH);
      if (uncertain === 'live guardian') {
        void c.inner.releaseGuardian(nav);
      } else {
        if (uncertain === 'other target generation')
          c.emit({ method: 'Target.targetCreated', params: { targetInfo: c.info('page') } });
        if (uncertain === 'reused guardian session')
          c.emit({
            method: 'Target.attachedToTarget',
            params: { sessionId: s, targetInfo: c.info('neighbor'), waitingForDebugger: false },
          });
        c.destroy('page', uncertain === 'nested destruction' ? 'not-root' : undefined);
      }
      if (uncertain === 'new guardian in flight') {
        await c.wait('old guardian detach on wire', () =>
          c.wire.some((m) => m.method === DETACH && m.params.sessionId === s)
        );
        c.inner.navs.set('page', { ...nav, session: 'replacement', retired: false });
      }
      if (close && uncertain !== 'no close answer')
        c.answer(
          uncertain === 'wrong request id' ? { ...close, id: close.id + 1000 } : close,
          uncertain === 'backend rejected close'
            ? undefined
            : uncertain === 'malformed success'
              ? {}
              : { success: true },
          uncertain === 'backend rejected close' ? failure : undefined
        );
      if (uncertain === 'private detach timed out') {
        const held = await c.wait('private detach pending', () =>
          c.held.find((m) => m.method === DETACH)
        );
        assert.ok(held.id > 2 ** 30);
        await nav.release;
      }
      await c.wait('failed private cleanup closes the client', () => c.closed());
      assert.equal(c.wire.filter((m) => m.method === DETACH && m.params.sessionId === s).length, 1);
      if (uncertain === 'no close answer') assert.equal(c.reply(close.id), undefined);
    });
}
