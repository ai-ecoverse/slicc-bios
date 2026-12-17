import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { download } from '../../node_modules/@ai-ecoverse/slicc-shared-web/harness/cdn.mjs';
import { boot } from './bios.mjs';
import { chrome, REGISTRY, registry, settledRow } from './packages-fixture.mjs';

const BROWSER = '@ai-ecoverse/sliccy-browser';

const CDP = '@ai-ecoverse/slicc-cdp';

const PIPELINE_CDP = '1.31.9';

async function browserRow(t, bare) {
  const JSH = '@ai-ecoverse/slicc-jsh';
  const shipped = JSON.parse(
    await readFile(new URL('../../src/packages/optional/catalog.json', import.meta.url), 'utf8')
  );
  const latest = JSON.parse(await download(`${REGISTRY}${BROWSER}/latest`));
  const browser = JSON.stringify({
    ...latest,
    dependencies: { ...latest.dependencies, [CDP]: PIPELINE_CDP },
  });
  registry.reset();
  chrome.overrides.set(
    '/packages/optional/catalog.json',
    JSON.stringify({ [JSH]: shipped[JSH], [BROWSER]: shipped[BROWSER] })
  );
  registry.docs.set(`${REGISTRY}${BROWSER}/latest`, browser);
  registry.docs.set(`${REGISTRY}${BROWSER}/${latest.version}`, browser);
  if (bare) {
    const real = JSON.parse(await download(`${REGISTRY}${CDP}/${PIPELINE_CDP}`));
    const { attestations, ...dist } = real.dist;
    assert.ok(attestations, `slicc-cdp ${PIPELINE_CDP} has provenance on npm`);
    registry.docs.set(`${REGISTRY}${CDP}/${PIPELINE_CDP}`, JSON.stringify({ ...real, dist }));
  }
  const page = await chrome.page(t);
  await boot(page);
  const row = await settledRow(page, 'jsh-browser');
  assert.deepEqual(page.errors, []);
  return { row, version: latest.version };
}

test('seven’s page offers sliccy-browser with a slicc-cdp that slicc-cdp’s pipeline built on main, though slicc-cdp’s certified dist-tag names another version', async (t) => {
  const { row, version } = await browserRow(t, false);
  assert.deepEqual([row.offered, row.withheld, row.newer], [version, undefined, undefined]);
});

test('seven’s page withholds sliccy-browser when the slicc-cdp it pins has no build provenance', async (t) => {
  const { row, version } = await browserRow(t, true);
  assert.notEqual(row.offered, version);
  assert.equal(
    row.newer?.reason ?? row.withheld,
    `npm has no record of where its slicc-cdp ${PIPELINE_CDP} was built`
  );
});
