import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { boot, opfs, run, screen } from './bios.mjs';
import { launch } from './chrome.mjs';

const chrome = await launch({ tools: false });
after(() => chrome.close());

const BOOT = 240000;

async function bootUnkernel(page, query) {
  await page.goto(`/os/unkernel.html${query}`);
  await page.within(BOOT, () =>
    Boolean(globalThis.sliccUnkernel?.vm || globalThis.sliccUnkernel?.error)
  );
  const failed = await page.evaluate(() => globalThis.sliccUnkernel.error ?? null);
  assert.equal(failed, null, failed ?? '');
}

function exec(page, file, args = [], options = {}) {
  return page.evaluate(
    (file, args, options) => globalThis.sliccUnkernel.vm.exec(file, args, options),
    file,
    args,
    options
  );
}

test('boots unkernel under the SLICC UI, inline, with OPFS, host commands and fetch()', async (t) => {
  const page = await chrome.page(t);
  await boot(page);
  const files = await opfs(page);
  assert.ok(files.includes('node_modules/unkernel/dist/unkernel.wasm'));
  assert.ok(files.includes('os/unkernel.js'));

  await bootUnkernel(page, '?worker=0&data=0');
  const info = await page.evaluate(() => globalThis.sliccUnkernel.info);
  t.diagnostic(`booted ${info.distroName} in ${info.booted} ms (${info.said})`);

  const uname = await exec(page, 'uname', ['-m']);
  assert.equal(uname.stdout.trim(), 'aarch64');
  const release = await exec(page, 'cat', ['/etc/os-release']);
  assert.match(release.stdout, /Alpine/);

  await exec(page, 'sh', [
    '-c',
    'mkdir -p /mnt/slicc/home && echo from-guest > /mnt/slicc/home/guest.txt',
  ]);
  const written = await page.evaluate(async () => {
    const root = await navigator.storage.getDirectory();
    const home = await root.getDirectoryHandle('home');
    return (await (await home.getFileHandle('guest.txt')).getFile()).text();
  });
  assert.equal(written, 'from-guest\n');
  await page.evaluate(async () => {
    const root = await navigator.storage.getDirectory();
    const home = await root.getDirectoryHandle('home', { create: true });
    const writable = await (
      await home.getFileHandle('host.txt', { create: true })
    ).createWritable();
    await writable.write('from-host\n');
    await writable.close();
  });
  const read = await exec(page, 'cat', ['/mnt/slicc/home/host.txt']);
  assert.equal(read.stdout, 'from-host\n');
  const listed = await exec(page, 'ls', ['/mnt/slicc/node_modules/@ai-ecoverse']);
  assert.match(listed.stdout, /slicc-kernel/);

  const notified = await exec(page, 'slicc-notify', ['hello', 'page']);
  assert.equal(notified.exitCode, 0);
  assert.deepEqual(await page.evaluate(() => globalThis.sliccUnkernel.notes), ['hello page']);
  const host = JSON.parse((await exec(page, 'slicc-host')).stdout);
  assert.equal(host.crossOriginIsolated, true);

  const fetched = await exec(page, 'wget', ['-qO-', 'http://registry.npmjs.org/unkernel']);
  assert.match(fetched.stdout, /"name":"unkernel"/);

  await page.until(() =>
    document
      .querySelector('slicc-app')
      ?.dock?.api.panels.some((panel) => panel.id.startsWith('terminal:'))
  );
  await run(page, 'echo "unkernel says $(uname -m)"');
  await page.within(30000, async () => {
    const { dock } = document.querySelector('slicc-app');
    const id = dock.api.panels
      .map((panel) => panel.id)
      .findLast((id) => id.startsWith('terminal:'));
    return dock.content(id).screen.textContent.includes('unkernel says aarch64');
  });
  t.diagnostic((await screen(page)).trim().slice(-400));
});

test('runs SLICC wasm tools from the guest through slicc-kernel (slicc-run)', async (t) => {
  const page = await chrome.page(t);
  await boot(page);
  await bootUnkernel(page, '?worker=0&data=0&net=off');
  const ran = await exec(page, 'slicc-run', ['echo', 'from-slicc-kernel;', 'uname', '-a']);
  t.diagnostic(JSON.stringify(ran));
  assert.equal(ran.exitCode, 0, ran.stderr);
  assert.match(ran.stdout, /from-slicc-kernel/);
});

test('boots unkernel in a worker on two CPUs', async (t) => {
  const page = await chrome.page(t);
  await boot(page);
  await bootUnkernel(page, '?worker=1&cpus=2&data=0');
  const cpus = await exec(page, 'nproc');
  assert.equal(cpus.stdout.trim(), '2');
  const read = await exec(page, 'ls', ['/mnt/slicc/node_modules']);
  assert.match(read.stdout, /unkernel/);
  const notified = await exec(page, 'slicc-notify', ['from-worker']);
  assert.equal(notified.exitCode, 0);
});
