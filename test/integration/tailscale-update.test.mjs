import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { ready } from './bios.mjs';
import { tailnetAvailable } from './tailnet.mjs';
import { chrome, curled, joinLocal, online, usable } from './tailscale-fixture.mjs';

const NAME = '@ai-ecoverse/wasm-tailscale';
const SERVED = '/packages/tailscale/';
const FILES = ['package.json', 'pnpm-lock.yaml'];
const before = new URL('fixtures/tailscale-1.104.7-1/', import.meta.url);
const now = new URL('../../src/packages/tailscale/', import.meta.url);

const pin = async (from) =>
  JSON.parse(await readFile(new URL('package.json', from), 'utf8')).dependencies[NAME];

const installed = (page) =>
  page.evaluate(async (name) => {
    let at = await navigator.storage.getDirectory();
    for (const part of `opt/tailscale/node_modules/${name}`.split('/'))
      at = await at.getDirectoryHandle(part);
    return JSON.parse(await (await (await at.getFileHandle('package.json')).getFile()).text())
      .version;
  }, NAME);

test('a browser signed in to a tailnet with Tailscale 1.104.7-1 is the same device after the update to the shipped release, with no new sign-in, and reaches a peer on Tailscale 1.104', {
  skip: !(tailnetAvailable && online && !usable),
}, async (t) => {
  const served = {};
  for (const file of FILES)
    served[`${SERVED}${file}`] = await readFile(new URL(file, before), 'utf8');
  const { tailnet, page, running } = await joinLocal(t, { ephemeral: false }, served);
  assert.equal(await installed(page), await pin(before));

  for (const path of Object.keys(served)) chrome.overrides.delete(path);
  await page.init('() => { delete globalThis.sliccTailscaleAuthKey; }');
  await page.reload();
  await ready(page);
  await page.until(() => {
    const tailnet = document.querySelector('slicc-app').model.network.status().tailnet;
    return (
      ['failed', 'needs-login'].includes(tailnet?.state) ||
      (tailnet?.state === 'running' && tailnet.node?.addresses?.length)
    );
  });
  const updated = await page.evaluate(
    () => document.querySelector('slicc-app').model.network.status().tailnet
  );
  assert.equal(await installed(page), await pin(now));
  assert.equal(updated.state, 'running', updated.detail ?? 'Tailscale asks to sign in again');
  assert.deepEqual(updated.node, running.node);

  const reached = await curled(
    page,
    `--noproxy '*' --max-time 30 ${tailnet.peer.web}`,
    'ts-updated-peer'
  );
  assert.equal(reached.code, '0', `curl to the peer exited ${reached.code}`);
  assert.match(reached.body, /hello from the local tailnet/);
});
