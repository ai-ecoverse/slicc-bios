import assert from 'node:assert/strict';
import { test } from 'node:test';
import { agentUp, connected, ready } from './bios.mjs';
import { bearerOf, chrome, helpers, LEDGER, llm, showSettings } from './chat-fixture.mjs';

test('a profile whose cone already has an Agent Plugin: the cone has its skill at once, while Settings shows its server Off, from the plugin, until the owner’s Turn on connects it without a sign-in, and Turn off turns it off again', {
  timeout: 30 * 60 * 1000,
}, async (t) => {
  const spec = (file) => `https://agent-plugins.org/schemas/1.1.0/${file}.schema.json`;
  const url = `${LEDGER}tally/mcp`;
  const plugin = {
    'plugin.json': JSON.stringify({ $schema: spec('plugin'), name: 'tally', version: '1.0.0' }),
    'skills/tally-sums/SKILL.md':
      '---\nname: tally-sums\ndescription: Adds up the tally.\n---\nAdd up the numbers.\n',
    'mcp.json': JSON.stringify({
      $schema: spec('mcp'),
      mcpServers: { tally: { type: 'streamable-http', url } },
    }),
  };
  const skill = {
    name: 'skill:tally-sums',
    description: 'Adds up the tally.',
    kind: 'skill',
    source: 'plugin',
    plugin: { name: 'tally', version: '1.0.0' },
  };
  const origin = { kind: 'plugin', name: 'tally' };
  const from = '\u00b7 From the plugin tally';
  const reached = () => llm.requests.filter((request) => request.url.startsWith(url));
  const page = await chrome.page(t);
  await page.init(helpers);
  await page.init(() => {
    window.opened = [];
    const open = window.open;
    window.open = function (...args) {
      window.opened.push(String(args[1]));
      return open.apply(this, args);
    };
  });
  await page.goto('/manifest.json');
  await page.evaluate(async (files) => {
    for (const [path, text] of Object.entries(files))
      await window.writeFile(`/home/cone/.agents/plugins/tally/${path}`, text);
  }, plugin);
  await page.goto('/');
  await ready(page, undefined, { tools: false });
  await agentUp(page);
  await showSettings(page);
  await page.evaluate(() => {
    window.seen = () => {
      const { model } = document.querySelector('slicc-app');
      const row = window.settingsPart('.accounts[data-group=mcp] [data-id="mcp:tally"]');
      const account = model.settings.accounts().find(({ id }) => id === 'mcp:tally');
      return {
        row: row && {
          state: row.querySelector('.state')?.textContent.trim(),
          origin: row.querySelector('[data-origin="plugin"]')?.textContent.trim(),
          actions: [...row.querySelectorAll('[data-action]')].map(({ dataset }) => dataset.action),
        },
        account: account && {
          state: account.state,
          status: account.status,
          origin: account.origin,
        },
        skills: model.agent.commands('cone').filter(({ source }) => source === 'plugin'),
      };
    };
    window.focusAction = (action) =>
      window.settingsPart(`[data-id="mcp:tally"] [data-action="${action}"]`).focus();
  });
  const waited = (ms, what, check, ...args) =>
    page.within(ms, check, ...args).catch(async (error) => {
      throw new Error(
        `${what}: ${error.message}\nseen: ${JSON.stringify(await page.evaluate(() => window.seen()))}`
      );
    });
  const reads = (state) =>
    waited(
      60000,
      `mcp:tally never read ${state}`,
      (state) => window.seen().row?.state === state,
      state
    );

  await waited(
    120000,
    'the cone never listed the plugin’s skill',
    () => window.seen().skills.length > 0
  );
  await reads('Off');
  assert.deepEqual(await page.evaluate(() => window.seen()), {
    row: { state: 'Off', origin: from, actions: ['enable-server'] },
    account: { state: 'disabled', status: 'disconnected', origin },
    skills: [skill],
  });
  assert.deepEqual(reached(), []);

  await page.evaluate(() => {
    window.opened = [];
    window.focusAction('enable-server');
  });
  await page.press('Enter');
  await connected(page, 'mcp:tally');
  await reads('Connected');
  assert.deepEqual(await page.evaluate(() => window.seen()), {
    row: { state: 'Connected', origin: from, actions: ['disable-server'] },
    account: { state: 'connected', status: 'connected', origin },
    skills: [skill],
  });
  assert.deepEqual(await page.evaluate(() => window.opened), []);
  assert.ok(reached().length > 0, 'the plugin server was never asked');
  assert.deepEqual(reached().map(bearerOf).filter(Boolean), []);

  await page.evaluate(() => window.focusAction('disable-server'));
  await page.press('Enter');
  await reads('Off');
  assert.deepEqual(await page.evaluate(() => window.seen()), {
    row: { state: 'Off', origin: from, actions: ['enable-server'] },
    account: { state: 'disabled', status: 'disconnected', origin },
    skills: [skill],
  });
});
