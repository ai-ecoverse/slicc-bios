import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { after } from 'node:test';
import { PENDING as PENDING_IN } from '../../src/seed/layer.js';
import { OWNER_LOCK } from '../../src/seed/tabs.js';
import { boot } from './bios.mjs';
import { launch } from './chrome.mjs';

export const chrome = await launch({ timeout: 120000 });

after(() => chrome.close());

export const bash = 'node_modules/@ai-ecoverse/wasm-bash';

const locked = JSON.parse(
  await readFile(new URL('../../src/packages/package-lock.json', import.meta.url), 'utf8')
).packages[bash];

export const SHIPPED = locked.version;

export const OLDER_BASH = '5.3.0-13';

const shipped = locked.integrity;

const older =
  'sha512-pusddMmR2Y7k1fSDtF8vCNzPcpe4LCPEvwPhsxhnx9V7NmMcdudBvPE1nKLzetnqNQtXLjVaMNvKPxzrLO9KGw==';

const files = ['package.json', 'package-lock.json', 'pnpm-lock.yaml'];

async function downgrade(pins) {
  const all = [[SHIPPED, OLDER_BASH], [shipped, older], ...pins];
  for (const file of files) {
    const text = await readFile(new URL(`../../src/packages/${file}`, import.meta.url), 'utf8');
    const pinned = all.reduce((data, [from, to]) => data.replaceAll(from, to), text);
    chrome.overrides.set(`/packages/${file}`, pinned);
  }
}

export function deploy() {
  for (const file of files) chrome.overrides.delete(`/packages/${file}`);
}

export async function read(page, path) {
  return page.evaluate(async (path) => {
    let dir = await navigator.storage.getDirectory();
    const names = path.split('/');
    const name = names.pop();
    for (const part of names) dir = await dir.getDirectoryHandle(part);
    return (await (await dir.getFileHandle(name)).getFile()).text();
  }, path);
}

export async function version(page) {
  return JSON.parse(await read(page, `${bash}/package.json`)).version;
}

export async function row(page, id) {
  return page.evaluate(
    (id) =>
      document
        .querySelector('slicc-app')
        .model.updates.list()
        .find((item) => item.id === id),
    id
  );
}

export const OLDER = ['slicc:/home# ', 'slicc:/home$ '];

export async function bootOlder(page, pins = []) {
  await downgrade(pins);
  await boot(page, OLDER);
  assert.equal(await version(page), OLDER_BASH);
  assert.equal((await row(page, 'bios')).state, 'current');
}

export const GRAMMARS = ['opt/grammars', 'var/lib/slicc/grammars'];

export const OLD_GRAMMARS = {
  'opt/grammars/node_modules/@shikijs/langs/package.json': '{"version":"4.5.0"}',
  'opt/grammars/mine/notes.txt': 'mine\n',
  'var/lib/slicc/grammars/pnpm-lock.yaml': "lockfileVersion: '9.0'\n",
};

export const CHECKED = 5 * 60 * 1000;

export const OWNED = `() => {
  const request = LockManager.prototype.request;
  LockManager.prototype.request = function (name, options, callback) {
    if (name !== ${JSON.stringify(OWNER_LOCK)} || !options?.ifAvailable || typeof callback !== 'function' || 'sliccOwnedAtLoad' in window)
      return request.apply(this, arguments);
    return request.call(this, name, options, (lock) => {
      window.sliccOwnedAtLoad = Boolean(lock);
      return callback(lock);
    });
  };
}`;

const MS =
  'sha512-GsCCIZDE/p3i96vtEqx+7dBUGXrc7zeSK3wwPHIaRThS+9OhWIXRqzs4d6k1SVU8g91DrNRWxWUGhp5KXQb2VA==';

const ESTREE =
  'sha512-dWHzHa2WqEXI/O1E9OjrocMTKJl2mSrEolh1Iomrv6U+JuNwaHXsXx9bLu5gG7BUWFIN0skIQJQ/L1rIex4X6w==';

const PREFIX =
  "lockfileVersion: '9.0'\n\nsettings:\n  autoInstallPeers: true\n  excludeLinksFromLockfile: false\n\nimporters:\n\n  .:\n    dependencies:\n";

export const BASE_LOCK = `${PREFIX}      '@types/ms':\n        specifier: 2.1.0\n        version: 2.1.0\n\npackages:\n\n  '@types/ms@2.1.0':\n    resolution: {integrity: ${MS}}\n\nsnapshots:\n\n  '@types/ms@2.1.0': {}\n`;

export const NEWER_LOCK = `${PREFIX}      '@types/estree':\n        specifier: 1.0.8\n        version: 1.0.8\n      '@types/ms':\n        specifier: 2.1.0\n        version: 2.1.0\n\npackages:\n\n  '@types/estree@1.0.8':\n    resolution: {integrity: ${ESTREE}}\n\n  '@types/ms@2.1.0':\n    resolution: {integrity: ${MS}}\n\nsnapshots:\n\n  '@types/estree@1.0.8': {}\n\n  '@types/ms@2.1.0': {}\n`;

export const AGENT_FILES = ['package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml'];

export const PENDING = PENDING_IN('opt/agent');

export function deployAgent(dependencies, lock) {
  const manifest = JSON.stringify({ name: 'slicc-bios-agent', private: true, dependencies });
  chrome.overrides.set('/packages/agent/package.json', manifest);
  chrome.overrides.set('/packages/agent/pnpm-lock.yaml', lock);
  chrome.overrides.set(
    '/packages/agent/pnpm-workspace.yaml',
    "minimumReleaseAgeExclude:\n  - '@ai-ecoverse/*'\n"
  );
}

export async function installedVersion(page, name) {
  return JSON.parse(await read(page, `opt/agent/node_modules/${name}/package.json`)).version;
}

export async function own(page) {
  return page.evaluate(() =>
    document
      .querySelector('slicc-app')
      .model.updates.packages()
      .filter((item) => item.origin === 'user')
      .map(({ id, state, version, pin, actions, error }) => ({
        id,
        state,
        version,
        pin,
        actions,
        error,
      }))
  );
}

export const EXEC_LOOP = [
  '#!/bin/bash',
  "{ cat /proc/mounts; stat -c 'tmp %d %i' /tmp; } > /root/loop-start.txt 2>&1",
  'n=0; f=0',
  "ok() { bash -c 'echo exec-ok' > /tmp/v 2>&1 && grep -q exec-ok /tmp/v; }",
  'while [ ! -e /tmp/stop ]; do',
  '  ok || { f=$((f+1)); cat /tmp/v >> /tmp/errs; }',
  '  n=$((n+1)); sleep 0.01',
  'done',
  'echo "loop n=$n fail=$f" > /tmp/loop',
].join('\n');

export const COMMAND = [`${bash}/bin/bash.wasm`, `${bash}/bin/bash`];

export const REPLACING = `slicc-kernel-replacing:v1:slicc-kernel:/${bash}`;

export const BASH_FILES = ['package.json', 'bin/bash', 'bin/bash.wasm'];
