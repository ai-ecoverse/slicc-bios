import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { closeSummary, observeClose, stockCloseStages } from './stock-close-stages.mjs';

const role = 'page',
  targetId = 'synthetic-page',
  sessionId = 'synthetic-session';
const close = { id: 21, method: 'Target.closeTarget', params: { targetId } };
const ack = { id: 21, result: { success: true } };
const lost = { method: 'Target.targetDestroyed', params: { targetId } };
const n = 2 ** 30 + 7;
function example(native = true, own = true) {
  const tap = stockCloseStages(),
    ch = tap.open(native);
  const raw = tap.socket();
  tap.opened(ch);
  const pub = (m, out) => ch.observe(m, out, false, role);
  if (own) {
    pub({ id: 1, method: 'Target.createTarget' }, true);
    pub({ id: 1, result: { targetId } }, false);
  }
  raw?.({ id: n, method: 'Target.attachToTarget', params: { targetId } }, true);
  raw?.({ id: n, result: { sessionId } }, false);
  pub(close, true);
  raw?.(close, true);
  const only = () => closeSummary([{ role, complete: false }], tap.report())[0];
  return { tap, ch, raw, pub, only };
}
for (const order of ['replyFirst', 'destroyFirst'])
  test('only flags escape for a matched close: ' + order, () => {
    const { ch, pub, raw, only } = example();
    for (const m of order === 'replyFirst' ? [ack, lost] : [lost, ack]) raw(m, false);
    raw({ id: n + 1, method: 'Target.detachFromTarget', params: { sessionId } }, true);
    raw({ id: n + 1, error: { code: -1, message: 'backend-text' } }, false);
    ch.end();
    pub(ack, false);
    assert.deepEqual(only(), {
      role,
      call: 'didNotReturn',
      publicReply: 'success',
      forward: 'observed',
      backendReply: 'success',
      retirementOrder: order,
      privateDetach: 'error',
      transportOrder: 'endBeforePublicReply',
    });
  });
for (const [label, payload, expected] of [
  ['normal', { result: {} }, 'ack'],
  ['array', { result: [] }, 'other'],
  ['both', { result: {}, error: { code: -1, message: 'backend-text' } }, 'other'],
  ['not an envelope', {}, 'other'],
])
  test('private detach sample: ' + label, () => {
    const { raw, only } = example();
    raw(lost, false);
    raw({ id: n + 1, method: 'Target.detachFromTarget', params: { sessionId } }, true);
    raw({ id: n + 1, ...payload }, false);
    assert.equal(only().privateDetach, expected);
  });
for (const [label, native, own] of [
  ['link', false, true],
  ['unowned target', true, false],
])
  test(label + ' cannot acquire lower-layer evidence', () => {
    const { ch, raw, pub, only } = example(native, own);
    raw?.(ack, false);
    pub(ack, false);
    ch.end();
    const r = only();
    assert.equal(r.publicReply, 'success');
    assert.equal(r.transportOrder, 'replyBeforeEnd');
    for (const k of ['forward', 'backendReply', 'retirementOrder', 'privateDetach'])
      assert.equal(r[k], 'unmeasured');
  });
for (const mode of ['reuse', 'two sockets', 'overlap', 'different command', 'different target'])
  test('ambiguous close is not joined: ' + mode, () => {
    const t = stockCloseStages(),
      ch = t.open(true),
      a = t.socket();
    if (mode === 'two sockets') t.socket();
    if (mode === 'overlap') t.open(true);
    t.opened(ch);
    const pub = (m, out) => ch.observe(m, out, false, role);
    pub({ id: 1, method: 'Target.createTarget' }, true);
    pub({ id: 1, result: { targetId } }, false);
    pub(close, true);
    a(
      mode === 'different target'
        ? { ...close, params: { targetId: 'other' } }
        : mode === 'different command'
          ? { ...close, id: 22 }
          : close,
      true
    );
    if (mode === 'reuse') {
      a(lost, false);
      a({ method: 'Target.targetCreated', params: { targetInfo: { targetId } } }, false);
    }
    assert.equal(closeSummary([{ role }], t.report())[0].forward, 'unmeasured');
  });
test('a report accepts only roles and fixed flags, including on duplicate or missing samples', () => {
  const s = {
    role,
    publicReply: 'not-a-stage',
    retirementOrder: 'diagnostic-text',
    frame: 'unexpected',
    id: 23,
  };
  for (const samples of [[], [s], [s, s], null]) {
    const out = closeSummary(
      [
        { role: 'unrecognized', complete: true },
        { role, complete: true },
      ],
      samples
    );
    assert.equal(out.length, 1);
    assert.equal(out[0].call, 'returned');
    assert.equal(out[0].publicReply, 'unmeasured');
    assert.ok(!/unexpected|diagnostic-text|not-a-stage|unrecognized|23/.test(JSON.stringify(out)));
  }
});
test('an unreadable public sample invalidates the table without producing raw fallback text', () => {
  const { ch, only } = example();
  ch.publicText('not a packet', false);
  const row = only();
  assert.equal(row.publicReply, 'unmeasured');
  assert.equal(row.forward, 'unmeasured');
});

test('the installed bridge still sends, receives and closes once if its sampler fails', async () => {
  const src = readFileSync(new URL('./stock-clients.test.mjs', import.meta.url), 'utf8');
  const begin = src.indexOf('    window.stockConnections = new Map();'),
    end = src.indexOf('    return true;\n  });\n  const server', begin);
  assert.ok(begin >= 0 && end > begin);
  const values = [],
    failure = new Error('original exception');
  const original = {
    send(v) {
      if (v === 'throws') throw failure;
      values.push(v);
    },
    close() {
      values.push('closed');
    },
  };
  const w = {
    stockTry: observeClose,
    stockStages: {
      open: () => ({
        publicText() {
          throw Error('observer failed');
        },
        end() {
          throw Error('observer failed');
        },
      }),
      opened() {
        throw Error('observer failed');
      },
    },
    stockOut: (s) => values.push(JSON.parse(s)),
    sliccBrowserHook: async () => original,
  };
  runInNewContext(src.slice(begin, end), { window: w, globalThis: w });
  assert.equal(await w.stockOpen(1, 'devtools', true), true);
  w.stockSend(1, 'invalid input', role);
  original.onmessage('original packet');
  original.onclose('original reason');
  assert.throws(
    () => w.stockSend(1, 'throws', role),
    (e) => e === failure
  );
  w.stockClose(1);
  assert.deepEqual(values, [
    'invalid input',
    { id: 1, text: 'original packet' },
    { id: 1, closed: 'original reason' },
    'closed',
  ]);
});
