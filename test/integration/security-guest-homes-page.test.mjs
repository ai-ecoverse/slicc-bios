import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { after, test } from 'node:test';
import { ready } from './bios.mjs';
import { launch } from './chrome.mjs';

const chrome = await launch({ tools: false, timeout: 120000 });
after(() => chrome.close());

const KEY = '0123456789';
const GUEST = `guest-${KEY}`;
const BEFORE = `/home/${GUEST}`;
const NOW = `/var/guests/${GUEST}`;
const SEAT = `/var/lib/slicc/agent/guests/${KEY}.json`;
const FILES = 2000;
const SIZE = 150_000;
const MOVE = 10 * 60 * 1000;
const KERNEL = '/node_modules/@ai-ecoverse/slicc-kernel/dist/index.js';
const SUMS =
  'cd "$1" && find . -type f ! -path "./tmp/*" -exec cksum {} + | sort -k 3 | cksum && find . -type f ! -path "./tmp/*" | wc -l';

const os = await readFile(new URL('../../src/seed/os.js', import.meta.url), 'utf8');
const AGENT = 'agent: await agentVersion(),\n  }));';
assert.equal(os.split(AGENT).length, 2, 'os.js names the agent to guestsAtStart');
const TIMED = "agent: ((globalThis.movingSince = performance.now()), '99.0.0'),\n  }));";

function watching() {
  window.sliccKernelDebug = true;
  window.sliccCutoverKernel = (create) => async (options) => {
    const kernel = await create(options);
    const { setHome } = kernel.users;
    kernel.users.setHome = async (...args) => {
      const account = await setHome(...args);
      window.movedAt = performance.now();
      return account;
    };
    window.probeKernel = kernel;
    return kernel;
  };
  window.sliccCutoverKernel.protocol = 'slicc7-cutover-v0';
}

async function fill({ user, home, seat, files, size, kernelModule }) {
  const { attachKernel } = await import(kernelModule);
  const root = await attachKernel(await window.probeKernel.connect());
  await window.probeKernel.users.add({ name: user, homeMode: 0o700, umask: 0o077 });
  for (let n = 0; n < 40; n += 1) await root.fs.mkdir(`${home}/work/${n}`);
  const batch = 20;
  for (let at = 0; at < files; at += batch)
    await Promise.all(
      Array.from({ length: Math.min(batch, files - at) }, (_, i) =>
        root.fs.writeFile(
          `${home}/work/${(at + i) % 40}/${at + i}.bin`,
          new Uint8Array(size).fill((at + i) % 251)
        )
      )
    );
  const text = JSON.stringify({ v: 1, cone: 'cone', expiresAt: null });
  const script =
    'chown -R "$1:$1" "$2" && umask 077 && mkdir -p "${3%/*}" && printf %s "$4" > "$3"';
  const ran = await root.run(['bash', '-c', script, 'fill', user, home, seat, text], { cwd: '/' });
  await root.close();
  return ran.stderr;
}

async function sums(page, folder) {
  const { status, stdout, stderr } = await page.evaluate(
    async (script, folder) => {
      const client = await globalThis.sliccKernelClient();
      return client.run(['bash', '-c', script, 'sums', folder], { cwd: '/' });
    },
    SUMS,
    folder
  );
  assert.equal(status, 0, stderr);
  return stdout;
}

const count = (page, folder) =>
  page.evaluate(async (folder) => {
    let dir = await navigator.storage.getDirectory();
    try {
      for (const part of folder.split('/').filter(Boolean))
        dir = await dir.getDirectoryHandle(part);
    } catch {
      return null;
    }
    const walk = async (dir) => {
      let files = 0;
      for await (const child of dir.values())
        files += child.kind === 'file' ? 1 : await walk(child);
      return files;
    };
    return walk(dir);
  }, folder);

const record = (page) =>
  page.evaluate(
    async (user) => (await window.probeKernel.users.list()).find(({ name }) => name === user)?.home,
    GUEST
  );

const asGuest = (page, file) =>
  page.evaluate(
    async ({ user, key, file, kernelModule }) => {
      const { kernelSource } = await import('/os/users.js');
      const { attachKernel } = await import(kernelModule);
      const source = kernelSource(window.probeKernel, undefined, attachKernel, { agent: '99.0.0' });
      try {
        const port = await source.connect({ user, agentId: `guest:${key}`, sudo: false });
        const guest = await attachKernel(port);
        const { length } = await guest.fs.readFile(file);
        await guest.close();
        return { length };
      } catch ({ code, message }) {
        return { code, message };
      }
    },
    { user: GUEST, key: KEY, file, kernelModule: KERNEL }
  );

async function started(page) {
  await ready(page);
  await page.until(() => typeof globalThis.sliccKernelClient === 'function');
}

async function filled(t) {
  const page = await chrome.page(t);
  chrome.overrides.set('/seed/os.js', os.replace(AGENT, TIMED));
  await page.init(watching);
  await page.goto('/');
  await started(page);
  const asked = { user: GUEST, home: BEFORE, seat: SEAT, files: FILES, size: SIZE };
  assert.equal(await page.evaluate(() => typeof window.movingSince), 'number');
  assert.equal(await page.evaluate(fill, { ...asked, kernelModule: KERNEL }), '');
  return { page, before: await sums(page, BEFORE) };
}

const settled = (page) =>
  page.within(
    MOVE,
    async (user, now) =>
      (await window.probeKernel?.users.list())?.find(({ name }) => name === user)?.home === now,
    GUEST,
    NOW
  );

async function complete(page, before) {
  assert.deepEqual([await count(page, BEFORE), await record(page)], [null, NOW]);
  assert.equal(await sums(page, NOW), before);
  assert.deepEqual(await asGuest(page, `${NOW}/work/7/7.bin`), { length: SIZE });
}

test('a guest’s folder with 2,000 files and 300 MB moves at a start, and a reload in the middle loses nothing', async (t) => {
  const { page, before } = await filled(t);
  await page.reload();
  await page.within(
    MOVE,
    async (now) => {
      let dir = await navigator.storage.getDirectory();
      try {
        for (const part of now.split('/').filter(Boolean)) dir = await dir.getDirectoryHandle(part);
      } catch {
        return false;
      }
      return (await dir.keys().next()).done === false;
    },
    NOW
  );
  const [was, is] = [await count(page, BEFORE), await count(page, NOW)];
  await page.reload();
  console.log(`reloaded with ${was} files in ${BEFORE} and ${is} in ${NOW}`);
  assert.ok(was > 0 && is > 0, `the reload came with ${was} files in the old folder and ${is} new`);
  await started(page);
  await settled(page);
  const took = await page.evaluate(() => window.movedAt - window.movingSince);
  console.log(`the start after the reload had the folder in place after ${Math.round(took)} ms`);
  await complete(page, before);
});

test('a guest’s folder with 2,000 files and 300 MB moves in one go within the time the agent waits', async (t) => {
  const { page, before } = await filled(t);
  await page.reload();
  await started(page);
  await settled(page);
  const took = await page.evaluate(() => window.movedAt - window.movingSince);
  console.log(`moved ${FILES} files, ${(FILES * SIZE) / 1e6} MB, in ${Math.round(took)} ms`);
  await complete(page, before);
  assert.ok(took < 120_000, `the move took ${took} ms`);
  assert.deepEqual(page.errors, []);
});

test('with full storage, a guest gets either the whole folder or no connection, and with room again nothing is missing', async (t) => {
  const { page, before } = await filled(t);
  const { origin } = new URL(chrome.url);
  const usage = await page.evaluate(async () => (await navigator.storage.estimate()).usage);
  const quota = (quotaSize) => page.send('Storage.overrideQuotaForOrigin', { origin, quotaSize });
  await quota(usage + 64 * 1024);
  await page.reload();
  const stopped = await started(page).then(
    () => null,
    ({ message }) => message
  );
  const seen = stopped ? null : await asGuest(page, `${NOW}/work/7/7.bin`);
  console.log(`with full storage: ${JSON.stringify({ stopped, seen })}`);
  if (seen?.code) assert.match(seen.code, /^(ENOTSUP|ENOSPC)$/, seen.message);
  else if (seen) await complete(page, before);
  await quota();
  await page.reload();
  await started(page);
  await settled(page);
  await complete(page, before);
});
