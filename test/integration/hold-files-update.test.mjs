import assert from 'node:assert/strict';
import { test } from 'node:test';
import { agentUp, boot, connectAccount, eventually, prompt, watch } from './bios.mjs';
import {
  eventually as chatEventually,
  chrome,
  helpers,
  KEY,
  toolResults,
  UPDATE,
} from './chat-fixture.mjs';
import { FILE, held, read, says, writing } from './hold-files-fixture.mjs';
import {
  BASH_PINS,
  bash,
  COREUTILS_PINS,
  coreutils,
  deployed,
  OLDER_BASH,
  OLDER_COREUTILS,
  SHIPPED,
  SHIPPED_COREUTILS,
} from './older-packages.mjs';

const versions = (page) =>
  Promise.all(
    [bash, coreutils].map(
      async (path) => JSON.parse(await read(page, `/${path}/package.json`)).version
    )
  );

async function agentRuns(page, word) {
  const before = toolResults.length;
  await page.evaluate(() => document.querySelector('slicc-app').show('chat'));
  await page.until(
    () => !!window.chatView() && !!window.deep(window.chatView().shadowRoot, 'textarea')
  );
  await page.evaluate(() => window.deep(window.chatView().shadowRoot, 'textarea').focus());
  await page.insert(`RUN: echo ${word}-$((40 + 2)) | cat`);
  await page.enter();
  await chatEventually(() => toolResults.length > before, 120000);
  const result = toolResults[before];
  assert.match(result.text, new RegExp(`^${word}-42$`, 'm'), JSON.stringify(result));
  await page.until(() => {
    const { agent } = document.querySelector('slicc-app').model;
    return !agent.busy(agent.active());
  });
}

async function writesOn(page, word, content) {
  await held(page, FILE);
  await says(page, `echo ${word} >&3 && cat ~/held.txt &&`, word);
  await eventually(async () => {
    const seen = await read(page, FILE);
    assert.equal(
      seen,
      content,
      `${FILE}: expected ${JSON.stringify(content)}, last read ${JSON.stringify(seen)}`
    );
  });
}

test('while the agent runs and the kernel holds a file a shell has open for writing, the running tab and then a second tab’s BIOS each replace a package in place: both updates complete, the shell writes on to its file, and the agent runs its next command', {
  timeout: 40 * 60 * 1000,
}, async (t) => {
  const page = await chrome.page(t);
  t.after(() => deployed(chrome.overrides));
  deployed(chrome.overrides, [...BASH_PINS, ...COREUTILS_PINS]);
  await page.init(helpers);
  await page.init(() => {
    globalThis.sliccTools = false;
  });
  await boot(page, [prompt, prompt.replace('#', '$')], { tools: false });
  assert.deepEqual(await versions(page), [OLDER_BASH, OLDER_COREUTILS]);
  await agentUp(page);
  await connectAccount(page, 'amazon-bedrock', KEY);
  await agentRuns(page, 'agent-older');
  await writing(page, 'one');

  deployed(chrome.overrides, COREUTILS_PINS);
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  const updated = await page.within(UPDATE, () => {
    const { state, error, log } = document.querySelector('slicc-app').model.updates.get('bios');
    return /ready|failed/.test(state) && { state, error, log };
  });
  assert.deepEqual(updated, {
    state: 'ready',
    error: null,
    log: `@ai-ecoverse/wasm-bash ${OLDER_BASH} → ${SHIPPED}`,
  });
  assert.deepEqual(await versions(page), [SHIPPED, OLDER_COREUTILS]);
  await writesOn(page, 'two', 'one\ntwo\n');
  await agentRuns(page, 'agent-updated');

  const other = await page.tab();
  const bios = await watch(other);
  deployed(chrome.overrides);
  await boot(other, undefined, { tools: false });
  assert.match(bios.texts('packages').at(-1), /^1\/\d+ downloaded from npm/);
  assert.deepEqual(await versions(page), [SHIPPED, SHIPPED_COREUTILS]);
  await page.send('Page.bringToFront');
  await writesOn(page, 'three', 'one\ntwo\nthree\n');
  await agentRuns(page, 'agent-bios');
  assert.deepEqual(page.errors, []);
  assert.deepEqual(other.errors, []);
});
