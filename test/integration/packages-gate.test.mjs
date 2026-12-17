import assert from 'node:assert/strict';
import { test } from 'node:test';
import { download } from '../../node_modules/@ai-ecoverse/slicc-shared-web/harness/cdn.mjs';
import { boot, run, shows } from './bios.mjs';
import {
  act,
  chrome,
  doc,
  items,
  LATEST,
  offer,
  packageItems,
  REGISTRY,
  registry,
  settledRow,
  state,
  XXD,
} from './packages-fixture.mjs';

test('a tarball whose integrity isn’t what npm serves for that version is removed again', async (t) => {
  const page = await chrome.page(t);
  offer(LATEST);
  const packument = JSON.parse(await download(`${REGISTRY}${XXD}`));
  packument.versions[LATEST[XXD]].dist = packument.versions['9.2.1167-1'].dist;
  for (const path of [XXD, XXD.replace('/', '%2f'), XXD.replace('/', '%2F')])
    registry.docs.set(`${REGISTRY}${path}`, JSON.stringify(packument));
  await boot(page);
  await state(page, 'xxd', 'available');

  assert.equal(
    await act(page, 'xxd', 'install'),
    "This version doesn't match the tested build, so it was removed again. Retry later."
  );
  const [xxd] = await items(page);
  assert.equal(xxd.state, 'failed');
  assert.equal(xxd.version, null);
  assert.deepEqual(xxd.actions, ['retry']);
  await run(page, 'xxd -v >/dev/null 2>&1; echo "never kept $((1000+$?))"');
  await shows(page, 'never kept 1127');

  assert.equal(
    await act(page, 'rsync', 'install'),
    "Couldn't install xxd, which rsync needs. Retry."
  );
  assert.equal((await items(page))[1].state, 'failed');
  assert.deepEqual(page.errors, []);
});

test('when npm’s latest fails the gate, the newest older version that passes is offered, and the row names latest’s blocker', async (t) => {
  const page = await chrome.page(t);
  offer({ [XXD]: '9.2.1186-1' });
  await boot(page);
  await run(page, `pnpm add -g ${XXD}@9.2.1172-1 >/dev/null 2>&1; echo "by hand $((40+$?))"`);
  await shows(page, 'by hand 40', 300000);
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await page.within(120000, () => {
    const [xxd] = document
      .querySelector('slicc-app')
      .model.updates.packages()
      .filter((item) => !item.preinstalled);
    return xxd?.version === '9.2.1172-1';
  });
  const [row] = await packageItems(page);
  assert.equal(row.state, 'installed', 'its latest has no provenance, so 9.2.1172-1 is the offer');
  assert.equal(row.offered, '9.2.1172-1');
  assert.deepEqual(row.newer, {
    version: '9.2.1186-1',
    reason: 'npm has no record of where it was built',
  });
  assert.deepEqual(page.errors, []);
});

test('seven’s page doesn’t offer a release npm marks deprecated, though its provenance passes, and the row names the deprecation', async (t) => {
  const page = await chrome.page(t);
  const version = '9.2.1172-1';
  offer({ [XXD]: version });
  const gone = JSON.stringify({
    ...(await doc(XXD, version)),
    deprecated: 'superseded; use 9.2.1186',
  });
  registry.docs.set(`${REGISTRY}${XXD}/latest`, gone);
  registry.docs.set(`${REGISTRY}${XXD}/${encodeURIComponent(version)}`, gone);
  await boot(page);
  const row = await settledRow(page, 'xxd');
  assert.notEqual(row.offered, version);
  assert.equal(
    row.newer?.reason ?? row.withheld,
    `wasm-xxd ${version} is deprecated on npm: superseded; use 9.2.1186`
  );
  assert.deepEqual(page.errors, []);
});

test('a release npm serves no attestation for yet, as in the minutes after homescoop publishes, is withheld, and the newest older attested version is offered (#910)', async (t) => {
  const page = await chrome.page(t);
  offer({ [XXD]: LATEST[XXD] });
  const fresh = '9.2.1172-2';
  const real = await doc(XXD, LATEST[XXD]);
  const published = {
    ...real,
    version: fresh,
    dist: {
      ...real.dist,
      attestations: {
        ...real.dist.attestations,
        url: `${REGISTRY}-/npm/v1/attestations/${XXD.replace('/', '%2f')}@${fresh}`,
      },
    },
  };
  registry.docs.set(`${REGISTRY}${XXD}/latest`, JSON.stringify(published));
  await boot(page);
  const [row] = await page.within(120000, () => {
    const rows = document
      .querySelector('slicc-app')
      .model.updates.packages()
      .filter((item) => !item.preinstalled);
    return (rows[0]?.offered || rows[0]?.registry === 'unreachable') && rows;
  });
  assert.equal(row.registry, undefined, JSON.stringify(row));
  assert.equal(row.offered, LATEST[XXD]);
  assert.deepEqual(row.newer, {
    version: fresh,
    reason: 'npm has no record of where it was built',
  });
  assert.equal(row.state, 'available');
  assert.deepEqual(page.errors, []);
});
