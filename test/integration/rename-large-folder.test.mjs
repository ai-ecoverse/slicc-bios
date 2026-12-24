import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { ready } from './bios.mjs';
import { launch } from './chrome.mjs';

const chrome = await launch({ tools: false, timeout: 120000 });
after(() => chrome.close());

const FROM = '/srv/measure/folder';
const TO = '/var/measure/folder';
const LARGE = { files: 2000, size: 150_000 };
const LONG = 10 * 60 * 1000;
const BUDGET = { timeout: 40 * 60 * 1000 };
const SUMS =
  'cd "$1" && find . -type f -exec cksum {} + | sort -k 3 | cksum && find . -type f | wc -l';

function watchKernel() {
  window.sliccKernelDebug = true;
  const count = async (folder) => {
    let dir = await navigator.storage.getDirectory();
    try {
      for (const part of folder.split('/').filter(Boolean))
        dir = await dir.getDirectoryHandle(part);
    } catch (error) {
      return error.name;
    }
    const walk = async (dir) => {
      let files = 0;
      for await (const child of dir.values())
        files += child.kind === 'file' ? 1 : await walk(child);
      return files;
    };
    return walk(dir);
  };
  window.countFiles = count;
  window.sliccCutoverKernel = (create) => async (options) => {
    const before = performance.now();
    const kernel = await create(options);
    const created = performance.now();
    const { attachKernel } = await import('/node_modules/@ai-ecoverse/slicc-kernel/dist/index.js');
    const client = await attachKernel(await kernel.connect());
    window.measureClient = client;
    window.lookAt = async (paths) => {
      const seen = {};
      for (const path of paths) {
        const kernelSees = await client.fs.lstat(path).then(
          ({ uid, gid, mode }) => `${uid}:${gid} ${(mode & 0o7777).toString(8)}`,
          ({ code }) => code
        );
        seen[path] = { kernelSees, files: await count(path) };
      }
      return seen;
    };
    window.atStart = {
      kernelMs: Math.round(created - before),
      seen: await window.lookAt(['/srv/measure/folder', '/var/measure/folder']),
    };
    return kernel;
  };
  window.sliccCutoverKernel.protocol = 'slicc7-cutover-v0';
}

async function begin(page, fn, ...args) {
  await page.evaluate(
    `(...args) => {
      const job = { at: performance.now() };
      window.job = job;
      (${fn})(...args).then(
        (value) => Object.assign(job, { value, ms: Math.round(performance.now() - job.at) }),
        (error) => Object.assign(job, { error: (error.code ?? error.name) + ': ' + error.message, ms: Math.round(performance.now() - job.at) })
      );
    }`,
    ...args
  );
}

async function ended(page) {
  await page.within(LONG, () => window.job.ms !== undefined);
  return page.evaluate(() => {
    const { value, error, ms } = window.job;
    return { value, error, ms };
  });
}

async function long(page, fn, ...args) {
  await begin(page, fn, ...args);
  return ended(page);
}

async function fill(folder, { files, size }) {
  const { fs } = window.measureClient;
  for (let n = 0; n < 40; n += 1) await fs.mkdir(`${folder}/${n}`);
  for (let at = 0; at < files; at += 20)
    await Promise.all(
      Array.from({ length: Math.min(20, files - at) }, (_, i) =>
        fs.writeFile(
          `${folder}/${(at + i) % 40}/${at + i}.bin`,
          new Uint8Array(size).fill((at + i) % 251)
        )
      )
    );
  const { status, stderr } = await window.measureClient.run(
    [
      'bash',
      '-c',
      'chown -R 1000:1000 "$1" && chmod 700 "$1" && mkdir -p "$2"',
      'own',
      folder,
      '/var/measure',
    ],
    { cwd: '/' }
  );
  if (status) throw new Error(stderr);
}

async function rename(from, to) {
  await window.measureClient.fs.rename(from, to);
}

async function sum(script, folder) {
  const { status, stdout, stderr } = await window.measureClient.run(
    ['bash', '-c', script, 'sums', folder],
    { cwd: '/' }
  );
  if (status) throw new Error(stderr);
  return stdout.split('\n').join(' ').trim();
}

const say = (what, facts) => console.log(`MEASURED ${what}: ${JSON.stringify(facts)}`);
const look = (page) => page.evaluate((paths) => window.lookAt(paths), [FROM, TO]);
const sums = async (page, folder) => (await long(page, sum, SUMS, folder)).value;

async function started(page) {
  await ready(page);
  await page.until(() => window.atStart !== undefined);
  return page.evaluate(() => window.atStart);
}

async function filled(t, shape) {
  const page = await chrome.page(t);
  await page.init(watchKernel);
  await page.goto('/');
  await started(page);
  const made = await long(page, fill, FROM, shape);
  assert.equal(made.error, undefined);
  say('filled', { ...shape, ms: made.ms });
  return { page, before: await sums(page, FROM) };
}

function one(seen, folder) {
  const other = folder === FROM ? TO : FROM;
  assert.equal(seen[other].kernelSees, 'ENOENT', JSON.stringify(seen));
  assert.equal(seen[other].files, 'NotFoundError', JSON.stringify(seen));
  assert.equal(seen[folder].kernelSees, '1000:1000 700', JSON.stringify(seen));
}

test('how long a rename to another parent takes', BUDGET, async (t) => {
  for (const shape of [{ files: 200, size: 150_000 }, LARGE, { files: 10_000, size: 1000 }]) {
    const { page, before } = await filled(t, shape);
    const moved = await long(page, rename, FROM, TO);
    const seen = await look(page);
    say('renamed', { ...shape, ...moved, seen });
    assert.equal(moved.error, undefined);
    one(seen, TO);
    assert.equal(await sums(page, TO), before);
    await page.close();
  }
});

test('what is there after a reload in the middle of a rename', BUDGET, async (t) => {
  for (const share of [0.1, 0.7]) {
    const { page, before } = await filled(t, LARGE);
    await begin(page, rename, FROM, TO);
    await page.within(
      LONG,
      async (to, least) => window.job.ms !== undefined || (await window.countFiles(to)) >= least,
      TO,
      LARGE.files * share
    );
    const middle = await page.evaluate(
      async (from, to) => ({
        ended: window.job.ms ?? null,
        from: await window.countFiles(from),
        to: await window.countFiles(to),
      }),
      FROM,
      TO
    );
    await page.reload();
    const start = await started(page);
    const seen = await look(page);
    say('reloaded', { share, middle, start, seen });
    const folder = seen[TO].kernelSees === 'ENOENT' ? FROM : TO;
    one(seen, folder);
    assert.equal(await sums(page, folder), before);
    await page.close();
  }
});

test('what a rename does with full storage', BUDGET, async (t) => {
  const { origin } = new URL(chrome.url);
  for (const room of [64 * 1024, -50_000_000]) {
    const { page, before } = await filled(t, LARGE);
    const usage = await page.evaluate(async () => (await navigator.storage.estimate()).usage);
    await page.send('Storage.overrideQuotaForOrigin', { origin, quotaSize: usage + room });
    const moved = await long(page, rename, FROM, TO);
    const after = await look(page);
    say('full', { room, usage, ...moved, after });
    await page.reload();
    const full = await started(page).catch(({ message }) => ({ failed: message.slice(0, 300) }));
    say('full, after a reload', { room, full });
    await page.send('Storage.overrideQuotaForOrigin', { origin });
    await page.reload();
    const start = await started(page);
    const seen = await look(page);
    say('room again', { room, start, seen });
    const folder = seen[TO].kernelSees === 'ENOENT' ? FROM : TO;
    one(seen, folder);
    assert.equal(await sums(page, folder), before);
    await page.close();
  }
});

test('whether Chrome moves a folder in one step', async (t) => {
  const page = await chrome.page(t);
  await page.goto('/');
  await ready(page);
  const facts = await page.evaluate(async () => {
    const root = await navigator.storage.getDirectory();
    const [a, b] = [
      await root.getDirectoryHandle('measure-a', { create: true }),
      await root.getDirectoryHandle('measure-b', { create: true }),
    ];
    const inner = await a.getDirectoryHandle('inner', { create: true });
    const move = typeof inner.move;
    const moved =
      move === 'function' ? await inner.move(b, 'inner').then(() => 'moved', String) : null;
    return {
      move,
      moved,
      agent: navigator.userAgent,
    };
  });
  say('directory move', facts);
});
