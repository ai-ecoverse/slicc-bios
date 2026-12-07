import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openFixtureLink } from './guard-link-launch.mjs';

test('the receipt and route come from the very entry and connection given to the guard', async (t) => {
  t.after(() => {
    delete globalThis.sliccLinkedBrowsers;
  });
  let opens = 0;
  let closed = 0;
  let result = { receipt: 'fixture-receipt' };
  const connection = {
    send(text) {
      assert.deepEqual(JSON.parse(text), {
        id: 1,
        method: 'Slicc.fixtureReceipt',
        params: { nonce: 'fresh-challenge' },
      });
      this.onmessage(JSON.stringify({ id: 1, result }));
    },
    close() {
      closed++;
    },
  };
  const entry = {
    runtime: 'leg/chrome',
    route: { kind: 'link' },
    open() {
      opens++;
      return connection;
    },
  };
  const entries = [{ runtime: 'other/chrome', open: assert.fail }, entry];
  globalThis.sliccLinkedBrowsers = () => entries;
  const open = () => openFixtureLink('leg/chrome', 'fresh-challenge', 1000);
  const opened = await open();
  assert.equal(opened.connection, connection);
  assert.equal(opened.route, entry.route);
  assert.equal(opened.receipt, result.receipt);
  result = {};
  await assert.rejects(open(), /missing receipt/);
  assert.equal(closed, 1);
  entries.push(entry);
  await assert.rejects(open(), /2 entries/);
  assert.equal(opens, 2);
});
