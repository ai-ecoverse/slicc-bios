import assert from 'node:assert/strict';
import { test } from 'node:test';
import { boot, trust } from './bios.mjs';
import {
  block,
  blockText,
  chrome,
  cli,
  confirm,
  deviceIs,
  devices,
  fragment,
  pairArgs,
  pairing,
  STEP,
  scratch,
  slicc,
} from './pair-fixture.mjs';

async function pairingIs(page, state, ms = STEP) {
  await page
    .within(
      ms,
      (state) =>
        document.querySelector('slicc-app')?.model?.network?.status().links?.pairing?.state ===
        state,
      state
    )
    .catch(async (error) => {
      throw new Error(
        `pairing never ${state}: ${error.message}\n${JSON.stringify(await pairing(page))}`
      );
    });
}

test('slicc open with seven already open: the new tab hands the pairing to the tab running SLICC, both show it, and the new tab keeps the device once the first one closes', {
  skip: !cli,
  timeout: 10 * 60 * 1000,
}, async (t) => {
  const home = await scratch(t, 'pair-open-');
  const owner = await chrome.page(t);
  await boot(owner);
  await owner.until(() => document.querySelector('slicc-app').model.tabs?.state().role === 'owner');
  const node = slicc(t, ['open', ...pairArgs('quay-studio').slice(1)], {
    home,
    env: { SLICC_OPEN_COMMAND: 'true' },
  });
  const url = await node.url();
  await node.saw(/opened the pairing URL in the default browser/);
  const [, , fp] = fragment(url);
  const fresh = await owner.tab();
  await fresh.goto(`/${new URL(url).hash}`);
  await fresh.until(
    () => document.querySelector('slicc-app').model.tabs?.state().role === 'follower'
  );
  await block(fresh, 'confirm');
  await pairingIs(owner, 'confirm');
  await confirm(fresh);
  await block(fresh, 'linked');
  await deviceIs(owner, fp, 'connected');
  await deviceIs(fresh, fp, 'connected');
  assert.deepEqual(owner.errors, []);
  await owner.close();
  await fresh.within(
    STEP,
    () => document.querySelector('slicc-app').model.tabs?.state().role === 'owner'
  );
  await deviceIs(fresh, fp, 'connected');
  assert.equal(
    await fresh.evaluate(
      (id) => Object.keys(JSON.parse(localStorage.getItem('slicc-os.paired'))).includes(id),
      fp
    ),
    true
  );
  assert.equal(node.urls.length, 1);
  assert.deepEqual(fresh.errors, []);
});

test('a new tab whose seven version differs from the running tab’s says why it can’t pair, and nothing pairs', {
  skip: !cli,
  timeout: 10 * 60 * 1000,
}, async (t) => {
  const home = await scratch(t, 'pair-skew-');
  const owner = await chrome.page(t);
  await boot(owner);
  await owner.until(() => document.querySelector('slicc-app').model.tabs?.state().role === 'owner');
  const switchboard = await owner.evaluate(async () => {
    const os = await (await navigator.storage.getDirectory()).getDirectoryHandle('os');
    return (await (await os.getFileHandle('switchboard.js')).getFile()).text();
  });
  await trust(owner, { 'os/switchboard.js': `${switchboard}\n` });
  const node = slicc(t, pairArgs('quay-studio'), { home });
  const url = await node.url();
  const fresh = await owner.tab();
  await fresh.goto(`/os/${new URL(url).hash}`);
  await block(fresh, 'failed');
  assert.match(await blockText(fresh), /Error: Another SLICC tab runs a different version/);
  assert.deepEqual(await pairing(fresh), {
    state: 'failed',
    error:
      'Another SLICC tab runs a different version, so this tab can’t link slicc. Reload the SLICC tabs, then open the pairing link again.',
  });
  assert.notEqual(
    await fresh.evaluate(() => document.querySelector('slicc-app').model.tabs.state().skew),
    null
  );
  assert.equal(await fresh.evaluate(() => location.hash), '');
  assert.equal((await pairing(owner)).state, 'idle');
  assert.deepEqual(await devices(owner), []);
  const instructions =
    /^slicc: to link (seven|SLICC), open the pairing URL below; \1 asks to link quay-studio \(/;
  assert.deepEqual(
    node.said.filter((line) => /pairing|paired/.test(line) && !instructions.test(line)),
    []
  );
});
