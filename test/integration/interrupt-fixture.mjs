import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { gzipSync } from 'node:zlib';
import { packTar } from 'modern-tar';
import { PARTS } from '../../src/seed/lend.js';
import { INSTALLER_NAME } from '../../src/seed/writers.js';
import { eventually } from './bios.mjs';

const NAME = 'base-interrupt-fixture';
export const FIXTURE = `node_modules/${NAME}`;
const SHIPPED = JSON.parse(
  await readFile(new URL('../../src/packages/package-lock.json', import.meta.url), 'utf8')
);
export const OLD_LOCK = await readFile(
  new URL('../../src/packages/pnpm-lock.yaml', import.meta.url)
);
export const NEW_LOCK = Buffer.concat([OLD_LOCK, Buffer.from('\n')]);

const manifest = (version) => JSON.stringify({ name: NAME, version });
export const V1 = {
  'package.json': manifest('1.0.0'),
  'a.js': 'a1',
  'b.js': 'b1',
  'old.js': 'old',
};
export const V2 = { 'package.json': manifest('2.0.0'), 'a.js': 'a2', 'b.js': 'b2' };

const hex = (bytes) => createHash('sha256').update(bytes).digest('hex');
const hashed = (files) =>
  Object.entries(files)
    .map(([name, body]) => `/${FIXTURE}/${name} ${Buffer.byteLength(body)} ${hex(body)}`)
    .sort();

export async function release(chrome, version, files) {
  const tar = await packTar(
    Object.entries(files).map(([name, body]) => ({
      header: { name: `package/${name}`, size: Buffer.byteLength(body) },
      body,
    }))
  );
  const gz = gzipSync(Buffer.from(tar));
  const path = `/packages/base-interrupt/${NAME}-${version}.tgz`;
  return {
    version,
    path,
    gz,
    resolved: new URL(path, chrome.url).href,
    integrity: `sha512-${createHash('sha512').update(gz).digest('base64')}`,
  };
}

export function deploy(chrome, { version, path, gz, resolved, integrity }, pnpmLock) {
  chrome.overrides.set(path, gz);
  chrome.overrides.set(
    '/packages/package-lock.json',
    JSON.stringify({
      ...SHIPPED,
      packages: { ...SHIPPED.packages, [FIXTURE]: { version, resolved, integrity } },
    })
  );
  chrome.overrides.set('/packages/pnpm-lock.yaml', pnpmLock);
}

export const expected = ({ files, recorded = files, from, lock, user }) => ({
  files,
  hashed: hashed(files),
  ledger: { integrity: from.integrity, files: hashed(recorded) },
  receipt: { resolved: from.resolved, integrity: from.integrity },
  lock: hex(lock),
  base: hex(lock),
  user,
});

export async function snapshot(dir, user) {
  const root = await navigator.storage.getDirectory();
  const at = async (path) => {
    let handle = root;
    const parts = path.split('/');
    const name = parts.pop();
    try {
      for (const part of parts) handle = await handle.getDirectoryHandle(part);
      return await (await handle.getFileHandle(name)).getFile();
    } catch {
      return null;
    }
  };
  const hex = async (file) => {
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', await file.arrayBuffer()));
    return Array.from(digest, (byte) => byte.toString(16).padStart(2, '0')).join('');
  };
  let folder = root;
  for (const part of dir.split('/')) folder = await folder.getDirectoryHandle(part);
  const files = {};
  const hashed = [];
  for await (const [name, handle] of folder.entries()) {
    if (handle.kind !== 'file') continue;
    const file = await handle.getFile();
    files[name] = await file.text();
    hashed.push(`/${dir}/${name} ${file.size} ${await hex(file)}`);
  }
  const db = await new Promise((resolve, reject) => {
    const request = indexedDB.open('slicc-bios-integrity');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  const ask = (store, query) =>
    new Promise((resolve, reject) => {
      const request = query(db.transaction(store).objectStore(store));
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  const source = await ask('sources', (store) => store.get(dir));
  const recorded = await ask('files', (store) => store.index('source').getAll(dir));
  db.close();
  const receipt = await at(`var/lib/bios/${dir}.json`);
  const kept = receipt ? JSON.parse(await receipt.text()) : null;
  const lock = await at('var/lib/slicc/pnpm-lock.yaml');
  const base = await at('opt/slicc/base/pnpm-lock.yaml');
  const mine = await at(user);
  return {
    files,
    hashed: hashed.sort(),
    ledger: {
      integrity: source?.integrity ?? null,
      files: recorded.map(({ path, size, sha256 }) => `${path} ${size} ${sha256}`).sort(),
    },
    receipt: kept && { resolved: kept.resolved, integrity: kept.integrity },
    lock: lock && (await hex(lock)),
    base: base && (await hex(base)),
    user: mine && { text: await mine.text(), modified: mine.lastModified },
  };
}

const WORKER = '/seed/lend-worker.js';

function hooked({ channel, dir, content, how, parts }) {
  const say = new BroadcastChannel(channel);
  const stored = async (folder, ...name) => {
    const root = await navigator.storage.getDirectory();
    const at = [...(await root.resolve(folder)), ...name].join('/');
    if (at.startsWith(dir) && !at.startsWith(parts)) say.postMessage(`stored ${at}`);
  };
  const { createSyncAccessHandle, move } = FileSystemFileHandle.prototype;
  FileSystemFileHandle.prototype.createSyncAccessHandle = async function (...args) {
    await stored(this);
    return createSyncAccessHandle.apply(this, args);
  };
  FileSystemFileHandle.prototype.move = async function (folder, name) {
    if (stuck) return new Promise(() => {});
    await stored(folder, name);
    return move.call(this, folder, name);
  };
  const { close, write } = FileSystemSyncAccessHandle.prototype;
  let stuck = false;
  FileSystemSyncAccessHandle.prototype.close = function () {
    if (!stuck) close.call(this);
  };
  FileSystemSyncAccessHandle.prototype.write = function (bytes, options) {
    if (!content || new TextDecoder().decode(bytes) !== content)
      return write.call(this, bytes, options);
    write.call(this, bytes.subarray(0, bytes.length >> 1), options);
    say.postMessage(`half of ${content}`);
    if (how === 'full') throw new DOMException('no room left', 'QuotaExceededError');
    stuck = true;
    return bytes.length;
  };
}

export async function hookWorker(chrome, options) {
  const source = await readFile(new URL('../../src/seed/lend-worker.js', import.meta.url), 'utf8');
  chrome.overrides.set(
    WORKER,
    `(${hooked})(${JSON.stringify({ ...options, parts: PARTS })});\n${source}`
  );
}

export const unhookWorker = (chrome) => chrome.overrides.delete(WORKER);

export function listen(channel) {
  window.heard = [];
  new BroadcastChannel(channel).onmessage = ({ data }) => window.heard.push(data);
}

export async function installers(chrome) {
  const { targetInfos } = await chrome.cdp.send('Target.getTargets');
  return targetInfos.filter(
    ({ type, url }) => type === 'shared_worker' && new URL(url).pathname === '/installer.js'
  );
}

export async function stopInstallers(chrome) {
  for (const { targetId } of await installers(chrome)) {
    const { sessionId } = await chrome.cdp.send('Target.attachToTarget', {
      targetId,
      flatten: true,
    });
    const expression = 'setTimeout(() => self.close())';
    await chrome.cdp.send('Runtime.evaluate', { expression }, sessionId);
    await chrome.cdp.send('Target.detachFromTarget', { sessionId });
  }
}

function wakeInstaller(name) {
  const { port } = new SharedWorker('/installer.js', name);
  return new Promise((resolve) => {
    port.onmessage = () => resolve(true);
    port.postMessage({ id: 1, op: 'hello' });
  });
}

export async function noInstaller(chrome, page) {
  await page.evaluate(wakeInstaller, INSTALLER_NAME);
  await stopInstallers(chrome);
  await eventually(async () =>
    assert.deepEqual(
      (await installers(chrome)).map(({ url }) => url),
      [],
      'installers still running'
    )
  );
}
