import assert from 'node:assert/strict';
import test from 'node:test';
import { PROTECTED } from '../../src/seed/guard.js';
import {
  errorFrame,
  flush,
  ordinary,
  plainFrame,
  protectedOrigin,
  protocol,
} from './guard-state-fixture.mjs';

const overlay = 'Overlay.setShowHinge';
const method = 'Page.captureScreenshot';
for (const mode of [
  'pending',
  'finished',
  'foreground',
  'sealed before',
  'protected before',
  'sealed during',
  'protected during',
  'private detach',
]) {
  test(`background redraw on the G2 guard: ${mode}`, async (t) => {
    const w = protocol(t),
      id = 'background';
    const e = w.target(id, 'page', { ...plainFrame('physical'), loaderId: 'initial' });
    w.hold((m) => {
      if (m.method !== 'Target.createTarget') return false;
      queueMicrotask(() => w.release(m, { result: { targetId: id } }));
      return true;
    });
    const created = await w.send('Target.createTarget', {
      url: ordinary,
      ...(mode === 'foreground' ? { background: false } : {}),
    });
    assert.equal(created.result?.targetId, id);
    const session = await w.attach(id),
      priv = 'guard-' + id;
    const commit = async () => {
      const f = mode.startsWith('sealed')
        ? errorFrame('physical')
        : {
            ...plainFrame('physical'),
            url: protectedOrigin + '/page',
            securityOrigin: protectedOrigin,
          };
      e.tree = { frame: { ...f, loaderId: 'replacement' } };
      e.info.url = f.url;
      w.emit({ method: 'Page.frameNavigated', sessionId: priv, params: { frame: e.tree.frame } });
      await flush();
    };
    if (mode.endsWith('before')) await commit();
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const mark = w.sent.length;
    w.hold((m) => m.method === method && m.id < 2 ** 30);
    const params = { format: 'png', fromSurface: true };
    const request = w.request(method, params, session);
    await flush();
    const calls = () => w.sent.slice(mark);
    const nudges = () => calls().filter((m) => m.method === overlay);
    if (mode.endsWith('before')) {
      const r = await request.answer;
      assert.ok(r.error);
      assert.equal(r.result, undefined);
      assert.deepEqual(
        calls().filter((m) => m.method === method),
        []
      );
      t.mock.timers.tick(700);
      await flush();
      assert.deepEqual(nudges(), []);
      return;
    }
    const shot = w.held.find((m) => m.method === method);
    assert.ok(shot);
    assert.deepEqual(shot.params, params);
    assert.equal(shot.sessionId, session);
    assert.equal(shot.id, request.id);
    if (mode === 'finished') w.release(shot);
    if (mode.endsWith('during')) await commit();
    if (mode === 'private detach') {
      w.emit({ method: 'Target.detachedFromTarget', params: { targetId: id, sessionId: priv } });
      await flush();
    }
    t.mock.timers.tick(699);
    await flush();
    assert.deepEqual(nudges(), []);
    t.mock.timers.tick(1);
    await flush();
    if (mode === 'pending') {
      assert.deepEqual(
        nudges().map((m) => [m.sessionId, m.params]),
        [
          [
            priv,
            {
              hingeConfig: {
                rect: { x: 0, y: 0, width: 0, height: 0 },
                contentColor: { r: 0, g: 0, b: 0, a: 0 },
              },
            },
          ],
          [priv, {}],
        ]
      );
      assert.ok(nudges().every((m) => m.id >= 2 ** 30));
    } else assert.deepEqual(nudges(), []);
    if (mode !== 'finished') w.release(shot);
    const out = await request.answer;
    if (mode.endsWith('during')) {
      assert.equal(out.error?.message, PROTECTED);
      assert.equal(out.result, undefined);
    } else if (mode !== 'private detach') {
      assert.equal(out.error, undefined);
      assert.equal(out.result.data, 'c3ludGhldGlj');
    }
    assert.equal(calls().filter((m) => m.method === method).length, 1);
  });
}
