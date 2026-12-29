import assert from 'node:assert/strict';
import { test } from 'node:test';
import { decide, plan, waitsFor } from './follow-guests-fixture.mjs';
import {
  answered,
  calls,
  guestSays,
  invites,
  onlyOwnerReads,
  pair,
  row,
} from './guest-work-fixture.mjs';

const BUDGET = '/home/cone/budget.md';
const DONE = 'The shopping list is ready: 2 items.';
const FITS = 'Yes, it fits the budget.';
const STEPS = ['write', 'edit', 'bash', 'codemode', 'read'];

plan(
  'make a shopping list',
  'list',
  [
    ['write', { path: 'list.csv', content: 'Lemonade,24\nBread rolls,80\n' }],
    ['edit', { path: 'list.csv', edits: [{ oldText: 'Lemonade,24', newText: 'Lemonade,30' }] }],
    ['bash', { command: 'sort list.csv > sorted.csv && cat sorted.csv' }],
    ['codemode', { code: "return (await tools.read({ path: 'sorted.csv' })).toUpperCase();" }],
    ['read', { path: 'sorted.csv' }],
  ],
  DONE
);
plan('fit our budget', 'budget', [['read', { path: BUDGET }]], FITS);

async function marks(owner) {
  await owner.evaluate(() => document.querySelector('slicc-app').show('chat'));
  await owner.until(() => {
    const all = [...window.deep('slicc-chat').shadowRoot.querySelectorAll('swc-response-status')];
    for (const status of all) if (!status.open) status.click();
    return all.length > 0 && all.every(({ open }) => open);
  });
  return owner.evaluate(() =>
    [...window.deep('slicc-chat').shadowRoot.querySelectorAll('[data-unasked]')].map((mark) =>
      mark.textContent.trim()
    )
  );
}

test('a guest invited as offered runs commands and a script, and writes, edits and reads files in their own folder without a click; only the owner reads that at each step, and is still asked before the guest’s request reads one of the owner’s files', {
  timeout: 30 * 60 * 1000,
}, async (t) => {
  const both = await pair(t);
  if (!both) return;
  const { guest, owner } = both;
  await owner.evaluate(async (path) => {
    const client = await window.sliccKernelClient();
    const script = 'umask 077; echo "300 euros" > "$1"; chown cone:cone "$1"';
    try {
      const made = await client.run(['bash', '-c', script, 'budget', path], { cwd: '/' });
      if (made.status) throw new Error(made.stderr);
    } finally {
      await client.close();
    }
  }, BUDGET);
  assert.equal((await invites(both)).on, true);
  const { on, text } = await row(owner, 'free');
  assert.deepEqual([on, text], [true, null]);

  await guestSays(both, 'Please make a shopping list.');
  await answered(owner, DONE);
  assert.deepEqual(
    await calls(owner),
    STEPS.map((name) => `${name} ran`)
  );
  const outputs = await owner.evaluate(() => window.toolCalls().map(({ output }) => output));
  assert.match(outputs[3], /BREAD ROLLS,80\s+LEMONADE,30/);
  assert.deepEqual(
    await marks(owner),
    STEPS.map(() => 'Ran without asking')
  );
  await answered(guest, DONE);
  await onlyOwnerReads(guest, 'without asking');

  await guestSays(both, 'Does that fit our budget?');
  const read = await waitsFor(owner, 'guest-tool');
  assert.deepEqual([read.tool, JSON.parse(read.args).path], ['read', BUDGET]);
  await decide(owner, read, 'once');
  await answered(owner, FITS);
  assert.deepEqual(await calls(owner, STEPS.length), ['read asked']);
  for (const page of [owner, guest]) assert.deepEqual(page.errors, []);
});
