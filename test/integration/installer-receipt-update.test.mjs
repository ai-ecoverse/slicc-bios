import assert from 'node:assert/strict';
import { test } from 'node:test';
import { update } from '../../src/seed/update.js';
import {
  DEPLOYMENT,
  fetched,
  holds,
  installed,
  kernel,
  others,
  pnpmed,
  record,
  refusal,
  refused,
  replays,
  shared,
  TARGET,
  text,
  unreadable,
  upgraded,
  v1,
  v2,
} from './installer-receipt-fixture.mjs';

const LOCKED = 'var/lib/slicc/pnpm-lock.yaml';

const LOST = 'the integrity ledger lost its IndexedDB connection';

function check() {
  fetched.length = 0;
  return update(kernel, { from: DEPLOYMENT, record });
}

for (const [when, fail, error, saved, again] of [
  [
    'rejects after it saved the deployed lockfile',
    () => (shared.late = new Error(LOST)),
    LOST,
    'new',
    1,
  ],
  [
    'is refused a package file, twice as the installer tries it again',
    () => (shared.faults = [refused, { ...refused }]),
    `write of ${refused.path} refused`,
    'old',
    2,
  ],
]) {
  test(`an update check that installs a new version with pnpm and whose installer run ${when} fails with that error, and the next check that succeeds reports the version installed before the failed check, so the rows offer Reload`, {
    timeout: 30000,
  }, async () => {
    const { ledger, untouched } = await installed(v2, 'new lock\n');
    fail();
    await assert.rejects(check(), { message: error });
    assert.deepEqual([shared.faults, pnpmed, replays], [[], 1, 1]);
    assert.equal(text(LOCKED), `${saved} lock\n`);

    const { version: from } = v1.entry;
    const { version: to } = v2.entry;
    assert.deepEqual(await check(), [{ name: 'receipt-fixture', from, to }]);
    assert.deepEqual([text(LOCKED), pnpmed, replays], [shared.lock, again, again]);
    await holds(ledger, TARGET, v2);
    assert.equal(await check(), null);
    assert.deepEqual(fetched, [`${DEPLOYMENT}pnpm-lock.yaml`]);
    assert.deepEqual(await others(ledger), untouched);
  });
}

test('an update check that rejects after it saved a deployed lockfile that changes no version reports no change on the next check', {
  timeout: 30000,
}, async () => {
  const { ledger, untouched } = await installed(v1, 'relocked\n');
  shared.late = new Error(LOST);
  await assert.rejects(check(), { message: LOST });
  assert.equal(await check(), null);
  assert.equal(await check(), null);
  assert.deepEqual([text(LOCKED), pnpmed, replays], [shared.lock, 1, 1]);
  await holds(ledger, TARGET, v1);
  assert.deepEqual(await others(ledger), untouched);
});

test('another page, which has no versions from before the failed check, reports no change after it, and the page whose check failed still does', {
  timeout: 30000,
}, async () => {
  await installed(v2, 'new lock\n');
  shared.late = new Error(LOST);
  await assert.rejects(check(), { message: LOST });
  const page = await import('../../src/seed/update.js?page=other');
  assert.equal(await page.update(kernel, { from: DEPLOYMENT, record }), null);
  const { version: from } = v1.entry;
  const { version: to } = v2.entry;
  assert.deepEqual(await check(), [{ name: 'receipt-fixture', from, to }]);
  assert.deepEqual([pnpmed, replays], [1, 1]);
});

for (const [what, first, pkg, next, found] of [
  [
    'adds a package reports it as new',
    null,
    v1,
    'new lock\n',
    [{ name: 'receipt-fixture', from: null, to: v1.entry.version }],
  ],
  ['upgrades a package reports both versions', v1, v2, 'new lock\n', upgraded],
  ['changes no version reports no change', v1, v1, 'relocked\n', []],
]) {
  test(`an update check whose deployed lockfile ${what}, and the next check reports nothing`, {
    timeout: 30000,
  }, async () => {
    const { ledger, untouched } = await installed(pkg, next, first);
    assert.deepEqual(await check(), found);
    assert.deepEqual([text(LOCKED), pnpmed, replays], [shared.lock, 1, 1]);
    assert.equal(await check(), null);
    await holds(ledger, TARGET, pkg);
    assert.deepEqual(await others(ledger), untouched);
  });
}

for (const [what, pkg, next, installs, compares] of [
  ['changes no version', v1, 'relocked\n', [], null],
  ['upgrades the package', v2, 'new lock\n', upgraded, upgraded],
]) {
  test(`an update check that can't read a package's installed version before it installs a lockfile that ${what} fails with that error and installs nothing, and Retry installs and reports only a version that changed`, {
    timeout: 30000,
  }, async () => {
    const { ledger, untouched } = await installed(pkg, next);
    shared.faults = [{ ...unreadable }];
    await assert.rejects(check(), refusal);
    assert.deepEqual([shared.faults, text(LOCKED), pnpmed, replays], [[], 'old lock\n', 0, 0]);
    await holds(ledger, TARGET, v1);

    assert.deepEqual(await check(), installs);
    assert.deepEqual([text(LOCKED), pnpmed, replays], [shared.lock, 1, 1]);
    assert.equal(await check(), null);
    await holds(ledger, TARGET, pkg);
    assert.deepEqual(await others(ledger), untouched);
  });

  test(`an update check that can't read a package's version after it installed a lockfile that ${what} fails with that error, as does a Retry that can't read it either, and the next Retry compares with the version read before the install without installing again`, {
    timeout: 30000,
  }, async () => {
    const { ledger, untouched } = await installed(pkg, next);
    shared.armed = [{ ...unreadable }];
    await assert.rejects(check(), refusal);
    assert.deepEqual(
      [shared.faults, shared.armed, text(LOCKED), pnpmed, replays],
      [[], [], shared.lock, 1, 1]
    );
    await holds(ledger, TARGET, pkg);

    shared.faults = [{ ...unreadable }];
    await assert.rejects(check(), refusal);
    assert.deepEqual([shared.faults, fetched], [[], [`${DEPLOYMENT}pnpm-lock.yaml`]]);

    assert.deepEqual(await check(), compares);
    assert.deepEqual(fetched, [`${DEPLOYMENT}pnpm-lock.yaml`]);
    assert.deepEqual([text(LOCKED), pnpmed, replays], [shared.lock, 1, 1]);
    assert.equal(await check(), null);
    await holds(ledger, TARGET, pkg);
    assert.deepEqual(await others(ledger), untouched);
  });
}
