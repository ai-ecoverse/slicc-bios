import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  at,
  holds,
  NEIGHBOR,
  neighbor,
  others,
  profile,
  RECEIPT,
  run,
  shared,
  TARGET,
  text,
  v1,
  v2,
  writes,
} from './installer-receipt-fixture.mjs';

const receipt = () => (text(RECEIPT) ? JSON.parse(text(RECEIPT)) : text(RECEIPT));

test('a current package with a healthy receipt is reused without a receipt write or a download, and a receipt it cannot read is left as it is', {
  timeout: 30000,
}, async () => {
  const ledger = await profile();
  assert.equal((await run(v1)).error, undefined);
  const kept = [text(RECEIPT), at(RECEIPT).lastModified];
  const quiet = { tarballs: [], receipts: [], stamped: 0, downloaded: 0, restamped: 0 };
  for (const refusal of [[], [['open', RECEIPT, 'NotAllowedError']]]) {
    const { result, error, tarballs, receipts, stamped } = await run(v1, ...refusal);
    assert.equal(error, undefined);
    const { downloaded, restamped } = result;
    assert.deepEqual({ tarballs, receipts, stamped, downloaded, restamped }, quiet);
    assert.deepEqual([text(RECEIPT), at(RECEIPT).lastModified], kept);
    await holds(ledger, TARGET, v1);
  }
});

for (const [kind, before, after, refusal] of [
  ['missing', null, v1, 'create'],
  ['empty', null, v1, 'write'],
  ['stale', v1, v2, 'write'],
]) {
  test(`a receipt left ${kind} by a refused write after the package and its hashes were recorded is restored by Retry, so a later lock without the package removes its files and hashes`, {
    timeout: 30000,
  }, async (t) => {
    const warn = t.mock.method(console, 'warn', () => {});
    const ledger = await profile();
    assert.equal((await run(before)).error, undefined);
    const untouched = await others(ledger);
    const old = text(RECEIPT);

    const failed = await run(after, [refusal, RECEIPT]);
    assert.equal(failed.error, `${refusal} of ${RECEIPT} refused`);
    await holds(ledger, TARGET, after);
    const left = text(RECEIPT);
    assert.equal(left, { missing: null, empty: '', stale: old }[kind]);
    if (kind === 'stale') assert.equal(receipt().integrity, v1.entry.integrity);

    const refused = await run(after, [refusal, RECEIPT]);
    assert.equal(refused.error, undefined, 'a receipt it can’t restore yet doesn’t fail the run');
    assert.deepEqual([refused.result.downloaded, refused.tarballs, text(RECEIPT)], [0, [], left]);
    assert.deepEqual(
      warn.mock.calls.map(({ arguments: [line] }) => line),
      [`receipt of ${TARGET} not restored yet: ${refusal} of ${RECEIPT} refused`]
    );

    const retried = await run(after);
    assert.equal(retried.error, undefined);
    assert.deepEqual(
      [retried.result.downloaded, retried.result.restamped, retried.tarballs, retried.receipts],
      [0, 1, [after.entry.resolved], [RECEIPT, RECEIPT]]
    );
    assert.equal(retried.stamped, Object.keys(after.files).length);
    const { resolved, integrity } = after.entry;
    assert.deepEqual(receipt(), { resolved, integrity, modes: true });
    await holds(ledger, TARGET, after);

    const reused = await run(after);
    assert.deepEqual([reused.error, reused.tarballs, reused.receipts], [undefined, [], []]);

    const dropped = await run(null);
    assert.equal(dropped.error, undefined);
    assert.equal(dropped.result.removed, 1);
    assert.equal(text(RECEIPT), null);
    await holds(ledger, TARGET);
    await holds(ledger, NEIGHBOR, neighbor);
    assert.deepEqual(await others(ledger), untouched);
  });
}

test('a refused save of the deployed lockfile after the packages and their receipts were replayed fails the run and keeps the saved lockfile, and Try again downloads nothing and copies the project files and the lockfile', {
  timeout: 30000,
}, async () => {
  const ledger = await profile();
  const SAVED = 'var/lib/slicc/pnpm-lock.yaml';
  shared.base = 'opt/slicc/base';
  shared.lock = 'old lock\n';
  assert.equal((await run(v1)).error, undefined);
  const untouched = await others(ledger);
  const kept = [text(SAVED), at(SAVED).lastModified];
  shared.lock = 'new lock\n';

  const failed = await run(v2, ['write', SAVED]);
  assert.equal(failed.error, `write of ${SAVED} refused`);
  await holds(ledger, TARGET, v2);
  const { resolved, integrity } = v2.entry;
  assert.deepEqual(receipt(), { resolved, integrity, modes: true });
  assert.equal(text(`${shared.base}/pnpm-lock.yaml`), shared.lock);
  assert.deepEqual([text(SAVED), at(SAVED).lastModified], kept);
  assert.deepEqual(await others(ledger), untouched);

  const retried = await run(v2);
  assert.deepEqual(
    [retried.error, retried.result.downloaded, retried.tarballs],
    [undefined, 0, []]
  );
  const copied = ['package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml'];
  assert.deepEqual(writes, [...copied.map((name) => `${shared.base}/${name}`), SAVED]);
  assert.equal(text(SAVED), shared.lock);
  await holds(ledger, TARGET, v2);
  assert.deepEqual(receipt(), { resolved, integrity, modes: true });
  assert.deepEqual(await others(ledger), untouched);
});
