import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { boot, ready, run, screen, shows } from './bios.mjs';
import { CANDIDATE, PACKAGE, PINS, PUBLISHED } from './candidate.mjs';
import { launch } from './chrome.mjs';
import { deployed } from './older-packages.mjs';

const PROMPTS = ['slicc:/home# '];
const chrome = await launch({ timeout: 120000 });
after(() => chrome.close());

const bios = (page) =>
  page.evaluate(() =>
    document
      .querySelector('slicc-app')
      .model.updates.list()
      .find((item) => item.id === 'bios')
  );

async function ended(page, states, what) {
  await page
    .within(
      5 * 60 * 1000,
      (states) =>
        states.includes(
          document
            .querySelector('slicc-app')
            .model.updates.list()
            .find((item) => item.id === 'bios')?.state
        ),
      states
    )
    .catch(async (error) => {
      throw new Error(`${what} never ended: ${JSON.stringify(await bios(page))} ${error}`);
    });
  return bios(page);
}

const version = (page) =>
  page.evaluate(async (path) => {
    let dir = await navigator.storage.getDirectory();
    for (const part of path.split('/')) dir = await dir.getDirectoryHandle(part);
    return JSON.parse(await (await (await dir.getFileHandle('package.json')).getFile()).text())
      .version;
  }, `node_modules/${PACKAGE}`);

async function works(page, mark, kept) {
  await run(
    page,
    `clear; echo "kept=$KEPT new=$(bash -c 'echo $((6 * 7))') lines=$(printf 'a\\nb\\n' | while read -r l; do echo "$l"; done | wc -l | tr -d ' ')"; echo ${mark}-$((40 + 2))`
  );
  await shows(page, `${mark}-42`, 120000);
  assert.match(await screen(page), new RegExp(`kept=${kept} new=42 lines=2`));
}

test('the unpublished build replaces the published one in a running seven and goes back, with the terminal and a running script open throughout', {
  timeout: 40 * 60 * 1000,
}, async (t) => {
  const page = await chrome.page(t);
  deployed(chrome.overrides, PINS[PUBLISHED]);
  await boot(page, PROMPTS);
  assert.equal(await version(page), PUBLISHED);
  for (const to of [CANDIDATE, PUBLISHED, CANDIDATE]) {
    const from = await version(page);
    await run(
      page,
      `clear; KEPT=${to}; rm -f /tmp/stop /tmp/ran; (while [ ! -e /tmp/stop ]; do sleep 0.2; done; echo "ran-$((40 + 2))" > /tmp/ran) & echo begun-$((40 + 2))`
    );
    await shows(page, 'begun-42');
    deployed(chrome.overrides, PINS[to]);
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    const row = await ended(page, ['ready', 'failed'], `${from} → ${to}`);
    assert.equal(row.state, 'ready', JSON.stringify(row));
    assert.equal(await version(page), to);
    await works(page, 'swapped', to);
    await run(page, 'clear; touch /tmp/stop; wait; cat /tmp/ran');
    await shows(page, 'ran-42', 120000);
    await page.reload();
    await ready(page, PROMPTS);
    const checked = await ended(page, ['current', 'ready', 'failed'], `the check with ${to}`);
    assert.equal(checked.state, 'current', JSON.stringify(checked));
    assert.equal(await version(page), to);
    await works(page, 'reloaded', '');
  }
  assert.deepEqual(
    page.errors.filter((error) => !/Transition was skipped/.test(error)),
    []
  );
});

test('the BIOS installs the unpublished build over the published one at a page load, goes back, and installs it again', {
  timeout: 20 * 60 * 1000,
}, async (t) => {
  const page = await chrome.page(t);
  await page.init('() => { globalThis.sliccTools = false; }');
  deployed(chrome.overrides, PINS[PUBLISHED]);
  await boot(page, PROMPTS, { tools: false });
  for (const to of [CANDIDATE, PUBLISHED, CANDIDATE]) {
    deployed(chrome.overrides, PINS[to]);
    await boot(page, PROMPTS, { tools: false });
    assert.equal(await version(page), to);
    await works(page, 'loaded', '');
  }
});
