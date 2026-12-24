import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { download } from '../../node_modules/@ai-ecoverse/slicc-shared-web/harness/cdn.mjs';
import { boot } from './bios.mjs';
import { deployed } from './older-packages.mjs';
import { act, chrome, items, offer, REGISTRY, registry, state } from './packages-fixture.mjs';
import { slowTarballs } from './slow-tarballs.mjs';
import {
  bios,
  CANDIDATE,
  DEBUG,
  ended,
  NO_TOOLS,
  PINS,
  PROMPTS,
  PUBLISHED,
  real,
} from './wasi-pnpm-candidate-fixture.mjs';

const GH = '@ai-ecoverse/wasi-gh';
const VERSIONS = ['2.102.0-3', '2.102.0-4'];
const TAKES = 6000;

const slow = await slowTarballs(/\/wasi-(?:gh|pnpm)-[^/]+\.tgz$/, (bytes, pace) =>
  Math.ceil((bytes * pace) / TAKES)
);
after(() => slow.close());

const size = async (name, version) =>
  (await download(`${REGISTRY}${name}/-/${name.split('/').pop()}-${version}.tgz`)).length;

const watch = (page, list, id) =>
  page.evaluate(
    ([list, id]) => {
      clearInterval(window.candidateWatch);
      window.candidateSeen = [];
      window.candidateLog = '';
      window.candidateWatch = setInterval(() => {
        const row = document
          .querySelector('slicc-app')
          .model.updates[list]()
          .find((item) => item.id === id);
        if (row?.progress) window.candidateSeen.push(row.progress);
        if (row?.progress && row.log) window.candidateLog = row.log;
      }, 50);
    },
    [list, id]
  );

async function shown(page, what, name, bytes) {
  const { seen, log } = await page.evaluate(() => ({
    seen: window.candidateSeen,
    log: window.candidateLog,
  }));
  const loads = seen.filter((one) => one.bytes).map((one) => one.bytes);
  const done = loads.map((one) => one.done);
  const phases = [...new Set(seen.map(({ phase }) => phase))];
  console.log(
    `candidate: ${what} showed ${new Set(done).size} byte counts up to ${done.at(-1)} of ${loads.at(-1)?.total}, phases ${phases}\n${log}`
  );
  assert.ok(new Set(done).size > 5, `${what}: ${JSON.stringify(loads)}`);
  assert.deepEqual(
    done,
    [...done].sort((a, b) => a - b),
    `${what} never goes back`
  );
  assert.ok(loads.at(-1).total >= bytes, `${what}: ${loads.at(-1).total} of ${bytes}`);
  assert.match(log, new RegExp(`^Downloading ${name}@\\S+: [\\d.]+ MB/[\\d.]+ MB`, 'm'), what);
  assert.doesNotMatch(log, /\{"|"name":/, what);
}

test('with the unpublished build, installing and updating a large optional package show bytes and a readable log', {
  timeout: 20 * 60 * 1000,
}, async (t) => {
  const page = await chrome.page(t);
  await page.init(DEBUG);
  await page.init(NO_TOOLS);
  offer({});
  deployed(chrome.overrides);
  chrome.overrides.set(
    '/packages/optional/catalog.json',
    JSON.stringify({ [GH]: { id: 'gh', label: 'gh' } })
  );
  registry.latest.set(GH, VERSIONS[0]);
  registry.slow = slow.route;
  await boot(page, PROMPTS, { tools: false });
  await state(page, 'gh', 'available');
  await watch(page, 'packages', 'gh');
  assert.equal(await act(page, 'gh', 'install'), 'ok', JSON.stringify(await items(page)));
  await shown(page, 'the install', GH, await size(GH, VERSIONS[0]));
  registry.latest.set(GH, VERSIONS[1]);
  assert.equal(await act(page, 'gh', 'refresh'), 'ok');
  await state(page, 'gh', 'outdated');
  await watch(page, 'packages', 'gh');
  assert.equal(await act(page, 'gh', 'update'), 'ok', JSON.stringify(await items(page)));
  await shown(page, 'the update', GH, await size(GH, VERSIONS[1]));
  assert.equal((await items(page)).find(({ id }) => id === 'gh').version, VERSIONS[1]);
  assert.deepEqual(real(page.errors), []);
});

test('the update to the unpublished build and the one back show bytes and a readable log', {
  timeout: 20 * 60 * 1000,
}, async (t) => {
  const page = await chrome.page(t);
  await page.init(DEBUG);
  await page.init(NO_TOOLS);
  offer({});
  deployed(chrome.overrides, PINS[PUBLISHED]);
  await boot(page, PROMPTS, { tools: false });
  registry.slow = slow.route;
  for (const to of [CANDIDATE, PUBLISHED]) {
    deployed(chrome.overrides, PINS[to]);
    await watch(page, 'list', 'bios');
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    const row = await ended(page, ['ready', 'failed'], `the update to ${to}`);
    assert.equal(row.state, 'ready', JSON.stringify(await bios(page)));
    await shown(
      page,
      `the update to ${to}`,
      '@ai-ecoverse/wasi-pnpm',
      await size('@ai-ecoverse/wasi-pnpm', to)
    );
    await page.reload();
    await boot(page, PROMPTS, { tools: false });
    await ended(page, ['current', 'failed'], `the check with ${to}`);
  }
  assert.deepEqual(real(page.errors), []);
});
