import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { after, test } from 'node:test';
import { gzipSync } from 'node:zlib';
import { packTar } from 'modern-tar';
import { fullStorage } from '../../src/seed/full.js';
import { boot, eventually, installable, ready, watch } from './bios.mjs';
import { launch } from './chrome.mjs';

const chrome = await launch({ tools: false, timeout: 120000 });
after(() => chrome.close());

const NAME = 'base-interrupt-fixture';
const FIXTURE = `node_modules/${NAME}`;
const SHIPPED = JSON.parse(
  await readFile(new URL('../../src/packages/package-lock.json', import.meta.url), 'utf8')
);
const OLD_LOCK = await readFile(new URL('../../src/packages/pnpm-lock.yaml', import.meta.url));
const NEW_LOCK = Buffer.concat([OLD_LOCK, Buffer.from('\n')]);
const INERT = '/base-interrupt.html';
const USER = 'home/base-interrupt/notes.txt';
const NOTES = 'the user’s own notes\n';
const REFUSED = `modeled: OPFS refused to write /${FIXTURE}/b.js`;

const manifest = (version) => JSON.stringify({ name: NAME, version });
const V1 = { 'package.json': manifest('1.0.0'), 'a.js': 'a1', 'b.js': 'b1', 'old.js': 'old' };
const V2 = { 'package.json': manifest('2.0.0'), 'a.js': 'a2', 'b.js': 'b2' };

const hex = (bytes) => createHash('sha256').update(bytes).digest('hex');
const hashed = (files) =>
  Object.entries(files)
    .map(([name, body]) => `/${FIXTURE}/${name} ${Buffer.byteLength(body)} ${hex(body)}`)
    .sort();

async function release(version, files) {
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

const FIRST = await release('1.0.0', V1);
const NEXT = await release('2.0.0', V2);

function deploy({ version, path, gz, resolved, integrity }, pnpmLock) {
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

const expected = ({ files, recorded = files, from, lock, user }) => ({
  files,
  hashed: hashed(files),
  ledger: { integrity: from.integrity, files: hashed(recorded) },
  receipt: { resolved: from.resolved, integrity: from.integrity },
  lock: hex(lock),
  base: hex(lock),
  user,
});

async function snapshot(dir, user) {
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

async function put(path, text) {
  let dir = await navigator.storage.getDirectory();
  const parts = path.split('/');
  const name = parts.pop();
  for (const part of parts) dir = await dir.getDirectoryHandle(part, { create: true });
  const writable = await (await dir.getFileHandle(name, { create: true })).createWritable();
  await writable.write(text);
  await writable.close();
}

function hold() {
  return new Promise((resolve, reject) => {
    const { port } = new SharedWorker('/installer.js', 'slicc-installer-2');
    window.held = port;
    port.onmessage = ({ data }) => {
      if ('progress' in data) return;
      if ('error' in data) reject(new Error(data.error));
      else resolve(typeof data.result?.born === 'number');
    };
    port.postMessage({ id: 1, op: 'hello' });
  });
}

function refusing(dir, path, message) {
  const seen = { armed: true, writes: [] };
  globalThis.baseInterrupt = seen;
  const create = FileSystemFileHandle.prototype.createWritable;
  FileSystemFileHandle.prototype.createWritable = async function (...args) {
    const root = await navigator.storage.getDirectory();
    const at = (await root.resolve(this))?.join('/') ?? '';
    if (seen.armed && at === path) {
      seen.writes.push(`refused ${at}`);
      throw new DOMException(message, 'QuotaExceededError');
    }
    if (at.startsWith(`${dir}/`)) seen.writes.push(`opened ${at}`);
    return create.apply(this, args);
  };
  return true;
}

function stage() {
  if (window.stale) return null;
  if (location.pathname !== '/') return { path: location.pathname };
  const item = document.querySelector('[data-step][data-state="failed"]');
  if (!item) return null;
  return {
    path: location.pathname,
    failed: item.dataset.step,
    output: item.querySelector('output').value,
    retry: [...document.querySelectorAll('.retry')].some((button) => !button.hidden),
  };
}

async function installerWorker(t) {
  const href = new URL('/installer.js', chrome.url).href;
  const { targetInfos } = await chrome.cdp.send('Target.getTargets');
  const found = targetInfos.filter(({ type, url }) => type === 'shared_worker' && url === href);
  assert.equal(found.length, 1, `installer workers: ${JSON.stringify(targetInfos)}`);
  const { sessionId } = await chrome.cdp.send('Target.attachToTarget', {
    targetId: found[0].targetId,
    flatten: true,
  });
  t.after(() => chrome.cdp.send('Target.detachFromTarget', { sessionId }).catch(() => {}));
  return (expression) =>
    chrome.cdp
      .send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, sessionId)
      .then(({ result, exceptionDetails }) => {
        if (exceptionDetails) throw new Error(exceptionDetails.exception?.description);
        return result.value;
      });
}

test('a base package whose write fails partway keeps the old lock, receipt and hashes and leaves /home alone, and Try again rolls forward to the deployed lock', {
  timeout: 15 * 60 * 1000,
}, async (t) => {
  const page = await chrome.page(t);
  const served = [
    INERT,
    FIRST.path,
    NEXT.path,
    '/packages/package-lock.json',
    '/packages/pnpm-lock.yaml',
  ];
  t.after(() => {
    for (const path of served) chrome.overrides.delete(path);
  });
  chrome.overrides.set(INERT, '<!doctype html><title>base-interrupt</title>');
  deploy(FIRST, OLD_LOCK);
  await boot(page, undefined, { tools: false });
  await page.goto(INERT);
  await page.evaluate(put, USER, NOTES);
  const before = await page.evaluate(snapshot, FIXTURE, USER);
  assert.equal(before.user?.text, NOTES);
  assert.deepEqual(before, expected({ files: V1, from: FIRST, lock: OLD_LOCK, user: before.user }));

  const holder = await page.tab();
  await holder.goto(INERT);
  assert.equal(await holder.evaluate(hold), true);
  const installer = await installerWorker(t);
  assert.equal(
    await installer(
      `(${refusing})(${JSON.stringify(FIXTURE)}, ${JSON.stringify(`${FIXTURE}/b.js`)}, ${JSON.stringify(REFUSED)})`
    ),
    true
  );
  deploy(NEXT, NEW_LOCK);
  await page.send('Page.bringToFront');
  const bios = await watch(page);
  await page.goto('/');
  const stopped = await page.within(5 * 60 * 1000, stage);
  const output = fullStorage({ name: 'QuotaExceededError' });
  assert.deepEqual(stopped, { path: '/', failed: 'packages', output, retry: true });
  const failed = await installer('globalThis.baseInterrupt.writes');
  t.diagnostic(`fixture writes in the failed run: ${failed.join(', ')}`);
  assert.deepEqual(
    [...new Set(failed)],
    [`opened ${FIXTURE}/a.js`, `refused ${FIXTURE}/b.js`],
    'the run wrote the first file of the new version and was refused at the second'
  );
  assert.deepEqual(
    await page.evaluate(snapshot, FIXTURE, USER),
    expected({
      files: { ...V1, 'a.js': V2['a.js'] },
      recorded: V1,
      from: FIRST,
      lock: OLD_LOCK,
      user: before.user,
    })
  );

  assert.equal(await installer('globalThis.baseInterrupt.armed = false'), false);
  await page.evaluate(() => {
    window.stale = true;
    document.querySelector('.diagnostics .retry').click();
  });
  assert.deepEqual(await page.within(5 * 60 * 1000, stage), { path: '/os/' });
  await ready(page, undefined, { tools: false });
  const retried = (await installer('globalThis.baseInterrupt.writes')).slice(failed.length);
  t.diagnostic(`fixture writes in the retry: ${retried.join(', ')}`);
  assert.deepEqual(retried, [
    `opened ${FIXTURE}/a.js`,
    `opened ${FIXTURE}/b.js`,
    `opened ${FIXTURE}/package.json`,
  ]);
  await eventually(() =>
    assert.match(
      bios.texts('packages').at(-1) ?? '',
      new RegExp(`^1/${installable + 1} downloaded from npm, `)
    )
  );
  assert.deepEqual(
    await page.evaluate(snapshot, FIXTURE, USER),
    expected({ files: V2, from: NEXT, lock: NEW_LOCK, user: before.user })
  );
});
