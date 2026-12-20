import assert from 'node:assert/strict';
import { test } from 'node:test';
import { popupDocument } from './guard-popup-document.mjs';

const ordinary = 'http://ordinary.test';
const first = `${ordinary}/doc?n=popup-tag`;
const again = { url: `${first}&again=1` };

async function recorder(t, nav = { loaderId: 'next' }) {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
  let listen;
  const events = [];
  const calls = [];
  const popup = popupDocument(
    {
      on(fn) {
        listen = fn;
        return () => {
          listen = undefined;
        };
      },
    },
    ordinary,
    {
      events,
      async send(method, params, sessionId) {
        calls.push({ method, params, sessionId });
        if (method === 'Target.attachToTarget') return { sessionId: 'parent' };
        if (method === 'Runtime.evaluate') return { result: { value: 'opened' } };
        if (method === 'Page.navigate') return nav;
        return {};
      },
    }
  );
  t.after(popup.close);
  await popup.send('Target.attachToTarget', { targetId: 'opener' });
  await popup.send('Target.setAutoAttach', { autoAttach: true });
  return {
    popup,
    opens: () => popup.send('Runtime.evaluate', {}, 'parent'),
    attach(targetId, openerId, sessionId) {
      events.push({
        method: 'Target.attachedToTarget',
        params: { sessionId, targetInfo: { type: 'page', targetId, openerId } },
      });
    },
    commit: (frame) => listen({ method: 'Page.frameNavigated', params: { frame } }),
    sent: () => calls.filter((c) => c.method === 'Page.navigate'),
  };
}

test('popup setup waits for its own public child attachment before open returns, then its first document before navigating', async (t) => {
  const { popup, opens, attach, commit, sent } = await recorder(t);
  attach('stale', 'opener', 'stale');
  let returned = false;
  const opening = opens().then(() => {
    returned = true;
  });
  attach('other', 'another', 'other');
  await Promise.resolve();
  t.mock.timers.tick(2000);
  await Promise.resolve();
  assert.equal(returned, false);
  attach('popup', 'opener', 'child');
  t.mock.timers.tick(25);
  await opening;

  commit({ id: 'unrelated', url: first });
  commit({ id: 'popup', url: first, parentId: 'frame' });
  commit({ id: 'popup', url: 'about:blank' });
  const pending = popup.send('Page.navigate', again, 'child');
  assert.deepEqual(sent(), []);
  commit({ id: 'popup', url: first });
  t.mock.timers.tick(25);
  assert.deepEqual(await pending, { loaderId: 'next' });
  assert.deepEqual(sent(), [{ method: 'Page.navigate', params: again, sessionId: 'child' }]);
  popup.verify();
});

test('a missing popup attachment fails setup even if the runner consumes the command error', async (t) => {
  const { popup, opens, attach, sent } = await recorder(t);
  const absent = assert.rejects(opens(), /saw 1 other page attachments/);
  attach('other', 'another', 'other');
  await Promise.resolve();
  t.mock.timers.tick(5001);
  await absent;
  assert.throws(popup.verify, /popup attachment/);
  await assert.rejects(popup.send('Page.navigate', again), /no child session/);
  assert.deepEqual(sent(), []);
});

test('an aborted second navigation does not count as a missing beacon', async (t) => {
  const { popup, opens, attach, commit } = await recorder(t, { errorText: 'net::ERR_ABORTED' });
  const opened = opens();
  attach('popup', 'opener', 'child');
  await opened;
  commit({ id: 'popup', url: first });
  await assert.rejects(popup.send('Page.navigate', again, 'child'), /net::ERR_ABORTED/);
  assert.throws(popup.verify, /net::ERR_ABORTED/);
});
