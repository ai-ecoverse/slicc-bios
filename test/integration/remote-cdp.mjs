import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import WebSocket from 'ws';
import { CLI, cliEnv } from './cli.mjs';
import { cdpSocket } from './remote-cdp-waits.mjs';

export { httpJson, within } from './remote-cdp-waits.mjs';

export const NO_GRANT =
  "browser control from this device is off; turn on Browser for it in seven's Linked devices";
export const SWITCHED_OFF = "browser control from linked devices is off in seven's settings";
export const STOPPED = 'stopped in seven';

export const escaped = (text) => new RegExp(text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));

export const items = (page) =>
  page.evaluate(() =>
    document
      .querySelector('slicc-app')
      .model.live.items()
      .filter((item) => item.kind === 'cdp')
      .map(({ id, kind, label, what, asker, action }) => ({ id, kind, label, what, asker, action }))
  );

export const setSwitch = (page, value) =>
  page.evaluate(
    (value) => document.querySelector('slicc-app').model.switches.set('remote-browser', value),
    value
  );

export const stopChip = (page, id) =>
  page.evaluate((id) => document.querySelector('slicc-app').model.live.act(id), id);

export async function scratch(t, prefix = 'remote-cdp-') {
  const home = await mkdtemp(join(tmpdir(), prefix));
  t.after(() => rm(home, { recursive: true, force: true }));
  return {
    ...cliEnv(),
    HOME: home,
    XDG_CONFIG_HOME: join(home, 'config'),
    SLICC_CDP_PORTS: '9300-9309',
    SLICC_NO_TELEMETRY: '1',
  };
}

export function startCdp(t, args, { env, page = null } = {}) {
  const node = spawn(CLI, args, {
    stdio: ['pipe', 'pipe', 'pipe'],
    env: env ?? cliEnv({ SLICC_CDP_PORTS: '9300-9309', SLICC_NO_TELEMETRY: '1' }),
  });
  const events = [];
  const stderr = [];
  node.stderr.on('data', (chunk) => stderr.push(chunk.toString()));
  createInterface({ input: node.stdout }).on('line', (line) => {
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      return;
    }
    if (message.nonce) {
      page?.evaluate((line) => globalThis.sliccLinkReceive(line), line).catch(() => {});
      return;
    }
    events.push(message);
  });
  const exited = new Promise((resolve) =>
    node.on('exit', (code, signal) => resolve({ code, signal }))
  );
  const run = { node, events, stderr, exited };
  run.stop = async () => {
    if (node.exitCode === null) node.kill('SIGTERM');
    return exited;
  };
  t.after(() => run.stop());
  return run;
}

export async function waitListening(run, ms = 120000) {
  const end = Date.now() + ms;
  for (;;) {
    const found = run.events.find((event) => event.event === 'listening' && event.url);
    if (found) return found.url;
    if (run.node.exitCode !== null)
      assert.fail(
        `slicc cdp exited ${run.node.exitCode} before listening: ${run.stderr.join('')}\n${JSON.stringify(run.events)}`
      );
    if (Date.now() >= end)
      assert.fail(
        `slicc cdp never listened: ${run.stderr.join('')}\n${JSON.stringify(run.events)}`
      );
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

export const dial = (url, step) => cdpSocket(new WebSocket(url), step);
