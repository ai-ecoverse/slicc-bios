import assert from 'node:assert/strict';
import { test } from 'node:test';
import { boot } from './bios.mjs';
import {
  act,
  chrome,
  items,
  LATEST,
  offer,
  packageItems,
  RSYNC,
  registry,
  settled,
  state,
  XXD,
} from './packages-fixture.mjs';

const unreachable = (page) =>
  page.within(120000, () => {
    const rows = document
      .querySelector('slicc-app')
      .model.updates.packages()
      .filter((item) => !item.preinstalled);
    return rows.length === 2 && rows.every((item) => item.registry === 'unreachable');
  });

test('npm’s data is cached in OPFS, so offline the rows still offer it after a reload', async (t) => {
  const page = await chrome.page(t);
  offer(LATEST);
  await boot(page);
  await state(page, 'rsync', 'available');
  const cache = await settled(
    page,
    'var/lib/slicc/optional/npm.json',
    (found) => found.entries[XXD]
  );
  assert.equal(cache.entries[XXD].version, '9.2.1172-1');

  registry.down = true;
  await boot(page);
  await state(page, 'rsync', 'available');
  assert.deepEqual(
    (await items(page)).map(({ id, offered, actions }) => [id, offered, actions]),
    [
      ['xxd', '9.2.1172-1', ['install']],
      ['rsync', '3.5.1-4', ['install']],
    ]
  );
  assert.ok(
    registry.asked.some((url) => url.endsWith(`${XXD}/latest`)),
    'it still asked npm'
  );
  assert.deepEqual(page.errors, []);
});

test('offline with no cache, the rows never block boot: unreachable with no Install, no version or description for the agent, and the panel’s refresh fetches again', async (t) => {
  const page = await chrome.page(t);
  offer(LATEST);
  registry.down = true;
  await boot(page);
  await unreachable(page);
  const offline = await packageItems(page);
  assert.deepEqual(
    offline.map(({ id, state, offered, description, actions, error, registry: why }) => [
      id,
      state,
      offered,
      description,
      actions,
      error,
      why,
    ]),
    [
      ['xxd', 'available', null, '', ['retry'], null, 'unreachable'],
      ['rsync', 'available', null, '', ['retry'], null, 'unreachable'],
    ]
  );
  const listing = await settled(page, 'etc/slicc/optional.json', () => true);
  assert.deepEqual(listing, [
    { id: 'xxd', package: XXD, label: 'xxd', commands: [], requires: [] },
    { id: 'rsync', package: RSYNC, label: 'rsync', commands: [], requires: ['xxd'] },
  ]);
  registry.down = false;
  await page.evaluate(() => document.querySelector('slicc-app').model.updates.refreshPackages());
  assert.deepEqual(
    (await items(page)).map(({ id, offered, actions }) => [id, offered, actions]),
    [
      ['xxd', '9.2.1172-1', ['install']],
      ['rsync', '3.5.1-4', ['install']],
    ]
  );
  assert.deepEqual(page.errors, []);
});

test('offline with no cache, a row’s Retry (as today’s spectrum sends it) fetches npm again', async (t) => {
  const page = await chrome.page(t);
  offer(LATEST);
  registry.down = true;
  await boot(page);
  await unreachable(page);
  registry.down = false;
  assert.equal(await act(page, 'xxd', 'retry'), 'ok');
  assert.equal((await items(page))[0].offered, '9.2.1172-1');
  assert.equal(await act(page, 'xxd', 'install'), 'ok');
  assert.equal((await items(page))[0].state, 'installed');
  assert.deepEqual(page.errors, []);
});
