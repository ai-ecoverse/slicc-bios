import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { after } from 'node:test';
import { launch } from './chrome.mjs';
import { CLI, cliEnv } from './cli.mjs';

export const cli = CLI;

export const chrome = await launch();

after(() => chrome.close());

export const PORTS = [17180, 17189];

export const STEP = 60_000;

export const origin = new URL(chrome.url).origin;

export const short = (fp) => `${fp.slice(0, 4)}…${fp.slice(-2)}`;

export const fragment = (url) => new URL(url).hash.slice('#slicc-pair='.length).split('.');

export async function scratch(t, prefix) {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

export function slicc(t, args, { home, env = {} }) {
  const node = spawn(cli, args, {
    stdio: ['pipe', 'pipe', 'pipe'],
    env: cliEnv({
      ...process.env,
      HOME: home,
      XDG_CONFIG_HOME: join(home, '.config'),
      SLICC_LOOPBACK_PORTS: PORTS.join('-'),
      SLICC_NO_TELEMETRY: '1',
      SLICC_NO_UPDATE_CHECK: '1',
      ...env,
    }),
  });
  const said = [];
  const urls = [];
  const out = [];
  createInterface({ input: node.stderr }).on('line', (line) => said.push(line));
  createInterface({ input: node.stdout }).on('line', (line) => {
    out.push(line);
    if (line.includes('#slicc-pair=')) urls.push(line.trim());
  });
  const exited = new Promise((resolve) => node.on('exit', (code) => resolve(code)));
  const run = { node, said, urls, out, exited };
  run.url = async (n = 1) => {
    const end = Date.now() + STEP;
    while (urls.length < n) {
      if (node.exitCode !== null) assert.fail(`slicc exited ${node.exitCode}: ${said.join('\n')}`);
      if (Date.now() > end) assert.fail(`slicc printed no pairing URL: ${said.join('\n')}`);
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    return urls[n - 1];
  };
  run.saw = async (pattern) => {
    const end = Date.now() + STEP;
    while (!said.some((line) => pattern.test(line))) {
      if (Date.now() > end) assert.fail(`slicc never said ${pattern}: ${said.join('\n')}`);
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  };
  run.stop = async () => {
    if (node.exitCode === null) node.kill('SIGTERM');
    return exited;
  };
  t.after(() => run.stop());
  return run;
}

export const pairArgs = (name, extra = []) => [
  'pair',
  '--page',
  `${origin}/`,
  '--name',
  name,
  '--no-kernel',
  '--no-jerk',
  ...extra,
];

const network = (page, fn, ...args) =>
  page.evaluate(
    new Function(
      'args',
      `return (${fn})(document.querySelector('slicc-app').model.network, ...args)`
    ),
    args
  );

export const pairing = (page) => network(page, (n) => n.status().links?.pairing ?? null);

export const devices = (page) => network(page, (n) => n.status().links?.devices ?? []);

export async function deviceIs(page, id, state, ms = STEP) {
  await page
    .within(
      ms,
      ([id, state]) =>
        document
          .querySelector('slicc-app')
          .model.network.status()
          .links?.devices.some((d) => d.id === id && d.state === state),
      [id, state]
    )
    .catch(async (error) => {
      throw new Error(
        `device ${id.slice(0, 8)} never ${state}: ${error.message}\n${JSON.stringify(await devices(page))}`
      );
    });
}

export async function openNetwork(page) {
  await page.evaluate(() => document.querySelector('slicc-app').show('network'));
  await page.until(
    () =>
      !!document
        .querySelector('slicc-app')
        .dock.content('network')
        ?.shadowRoot?.querySelector('section[data-pairing]')
  );
}

export async function block(page, state, ms = STEP) {
  await page
    .within(
      ms,
      (state) =>
        !!document
          .querySelector('slicc-app')
          ?.dock?.content('network')
          ?.shadowRoot?.querySelector(`section[data-pairing="${state}"]`),
      state
    )
    .catch(async (error) => {
      throw new Error(
        `the pairing block never showed ${state}: ${error.message}\n${JSON.stringify(await pairing(page))}`
      );
    });
}

export const blockText = (page) =>
  page.evaluate(() =>
    document
      .querySelector('slicc-app')
      .dock.content('network')
      .shadowRoot.querySelector('section[data-pairing]')
      .textContent.replace(/\s+/g, ' ')
      .trim()
  );

export async function enter(page, url) {
  await openNetwork(page);
  await block(page, 'idle');
  await page.evaluate(async (url) => {
    const panel = document.querySelector('slicc-app').dock.content('network');
    const section = panel.shadowRoot.querySelector('section[data-pairing="idle"]');
    const details = section.closest('details');
    if (details) details.open = true;
    const field = section.querySelector('#pair-url');
    field.value = url;
    field.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
    await panel.updateComplete;
    section.querySelector('[data-action="pair"]').click();
  }, url);
  return page
    .until(() => {
      const root = document.querySelector('slicc-app').dock.content('network').shadowRoot;
      if (root.querySelector('section[data-pairing]:not([data-pairing="idle"])')) return 'shown';
      return root
        .querySelector('section[data-pairing="idle"] [data-error="pairing"]')
        ?.textContent.trim();
    })
    .then((seen) => (seen === 'shown' ? null : seen));
}

export async function press(page, action) {
  await page.until((action) => {
    const button = document
      .querySelector('slicc-app')
      .dock.content('network')
      ?.shadowRoot?.querySelector(`section[data-pairing] [data-action="${action}"]`);
    if (!button || button.disabled || button.hasAttribute('pending')) return false;
    button.click();
    return true;
  }, action);
}

export const confirm = (page) => press(page, 'confirm-pairing');

export const rowOf = (page, id) =>
  page.evaluate((id) => {
    const item = document
      .querySelector('slicc-app')
      .dock.content('network')
      ?.shadowRoot?.querySelector(`li[data-device="${id}"]`);
    if (!item) return null;
    return {
      state: item.dataset.state,
      mode: item.dataset.mode,
      kind: item.dataset.kind,
      switches: item.querySelectorAll('[data-action^="access-"], [data-action="remote-control"]')
        .length,
      note: item.querySelector('[data-note]')?.textContent.trim() ?? null,
    };
  }, id);
