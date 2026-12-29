import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  at,
  holds,
  NEIGHBOR,
  neighbor,
  profile,
  RECEIPT,
  run,
  TARGET,
  text,
  v1,
  v2,
} from './installer-receipt-fixture.mjs';

const HELD = 'NoModificationAllowedError';
const LOG = 'var/log/slicc/integrity.log';
const said = (path) =>
  `A program has /${path} open, so SLICC can't change it yet. Close that program, then try again.`;

for (const [what, op, path] of [
  ['a file the new version changes', 'write', `${TARGET}/index.js`],
  ['the last file the new version writes', 'write', `${TARGET}/package.json`],
  ['a file the new version no longer has', 'remove', `${TARGET}/old.js`],
]) {
  test(`an update that can't change ${what} because a program holds it open says which file, keeps the old receipt and hashes, and Try again finishes the package`, async () => {
    const ledger = await profile();
    assert.equal((await run(v1)).error, undefined);
    const receipt = text(RECEIPT);

    const held = await run(v2, [op, path, HELD]);
    assert.equal(held.error, said(path));
    assert.equal(text(RECEIPT), receipt);
    assert.equal((await ledger.source(TARGET)).integrity, v1.entry.integrity);

    const retried = await run(v2);
    assert.deepEqual([retried.error, retried.tarballs], [undefined, [v2.entry.resolved]]);
    await holds(ledger, TARGET, v2);
    assert.equal(JSON.parse(text(RECEIPT)).integrity, v2.entry.integrity);
  });
}

test("an update that can't remove a package because a program holds one of its files open says so and keeps it whole, and Try again removes it", async () => {
  const ledger = await profile();
  assert.equal((await run(v1)).error, undefined);
  const receipt = text(RECEIPT);

  const held = await run(null, ['remove', TARGET, HELD]);
  assert.equal(held.error, said(TARGET));
  assert.equal(text(RECEIPT), receipt);
  await holds(ledger, TARGET, v1);

  const retried = await run(null);
  assert.deepEqual([retried.error, retried.result.removed], [undefined, 1]);
  assert.equal(text(RECEIPT), null);
  await holds(ledger, TARGET);
  await holds(ledger, NEIGHBOR, neighbor);
});

test("a changed file SLICC can't put back because a program holds it open isn't given up on: Try again puts it back at once", async () => {
  const ledger = await profile();
  assert.equal((await run(v1)).error, undefined);
  const path = `${TARGET}/index.js`;
  at(path).bytes = new TextEncoder().encode('changed');
  await ledger.tamper(`/${path}`);

  const held = await run(v1, ['write', path, HELD]);
  assert.equal(held.error, said(path));
  assert.deepEqual(await ledger.status(), { stopped: [], changed: [`/${path}`] });

  const retried = await run(v1);
  assert.deepEqual([retried.error, retried.result.repaired], [undefined, [`/${path}`]]);
  assert.deepEqual(await ledger.status(), { stopped: [], changed: [] });
  await holds(ledger, TARGET, v1);
  const events = text(LOG)
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line).event);
  assert.deepEqual(events, ['restored']);
});
