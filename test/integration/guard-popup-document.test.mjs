import assert from 'node:assert/strict';
import { test } from 'node:test';
import { popupDocument } from './guard-popup-document.mjs';

const ordinary = 'http://ordinary.test';
const first = `${ordinary}/doc?n=popup-tag`;

function recorder() {
  let listen;
  const popup = popupDocument(
    {
      on(fn) {
        listen = fn;
        return () => {
          listen = undefined;
        };
      },
    },
    ordinary
  );
  return {
    popup,
    commit(frame) {
      listen?.({ method: 'Page.frameNavigated', params: { frame } });
    },
  };
}

test('the second popup navigation needs the tagged first document in that main frame', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
  const { popup, commit } = recorder();
  t.after(popup.close);
  commit({ id: 'popup', url: 'about:blank' });
  commit({ id: 'other', url: first });
  commit({ id: 'popup', url: first, parentId: 'parent' });
  const wait = popup.beforeNavigate(`${first}&again=1`, 'popup');
  const missing = assert.rejects(wait, /first popup document commit: saw a different document/);
  t.mock.timers.tick(5001);
  await missing;

  const next = popup.beforeNavigate(`${first}&again=1`, 'popup');
  commit({ id: 'popup', url: first });
  t.mock.timers.tick(25);
  await next;
  await popup.beforeNavigate(`${first}&again=1`, 'popup');
});
