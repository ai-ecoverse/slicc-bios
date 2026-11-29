import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { env } from 'node:process';
import { after, test } from 'node:test';
import { boot, run, screen, shows } from './bios.mjs';
import { seed } from './boxes.mjs';
import { launch } from './chrome.mjs';
import { linuxAssets } from './linux-assets.mjs';

const assets = await linuxAssets();
const chrome = await launch({ tools: false, roots: [...assets.roots, ['/', 'src/']] });
after(() => chrome.close());

const FIXTURES = new URL('./fixtures/elf/', import.meta.url);
const TARBALL = env.SLICC_KERNEL_TARBALL;
const KERNEL = 'node_modules/@ai-ecoverse/slicc-kernel';

function debug() {
  globalThis.sliccKernelDebug = true;
}

async function patchedKernel() {
  if (!TARBALL) return;
  const tarball = await readFile(TARBALL);
  const lock = JSON.parse(
    await readFile(new URL('../../src/packages/package-lock.json', import.meta.url))
  );
  lock.packages[KERNEL].resolved = new URL('/test-packages/slicc-kernel.tgz', chrome.url).href;
  lock.packages[KERNEL].integrity =
    `sha512-${createHash('sha512').update(tarball).digest('base64')}`;
  chrome.overrides.set('/packages/package-lock.json', `${JSON.stringify(lock, null, 2)}\n`);
  chrome.overrides.set('/test-packages/slicc-kernel.tgz', tarball);
}

async function place(page, name, path) {
  const bytes = (await readFile(new URL(name, FIXTURES))).toString('base64');
  await page.evaluate(
    async (bytes, path) => {
      const names = path.split('/').filter(Boolean);
      let dir = await navigator.storage.getDirectory();
      for (const part of names.slice(0, -1))
        dir = await dir.getDirectoryHandle(part, { create: true });
      const file = await dir.getFileHandle(names.at(-1), { create: true });
      const writable = await file.createWritable();
      await writable.write(Uint8Array.from(atob(bytes), (c) => c.charCodeAt(0)));
      await writable.close();
    },
    bytes,
    path
  );
}

function sh(page, script) {
  return page.evaluate(async (script) => {
    globalThis.sliccTestClient ??= await globalThis.sliccKernelClient();
    const started = performance.now();
    const result = await globalThis.sliccTestClient.run(['bash', '-c', script], { cwd: '/home' });
    return { ...result, ms: Math.round(performance.now() - started) };
  }, script);
}

async function bootSeven(t) {
  const page = await chrome.page(t);
  await page.init(debug);
  await patchedKernel();
  await boot(page);
  await seed(page, [[assets.distro, assets.distro]]);
  await place(page, 'elf-tool', '/home/elf-tool');
  await place(page, 'elf-tool-x86_64', '/home/elf-tool-x86_64');
  const chmod = await sh(page, 'chmod 755 /home/elf-tool /home/elf-tool-x86_64');
  assert.equal(chmod.status, 0, chmod.stderr);
  return page;
}

test('runs a static aarch64 ELF in the Linux box through the linux command', async (t) => {
  const page = await bootSeven(t);
  const which = await sh(page, 'command -v linux linux-binfmt');
  assert.equal(which.status, 0, which.stderr);

  const cold = await sh(page, 'linux ./elf-tool hello a b');
  t.diagnostic(
    `cold: ${cold.ms} ms ${JSON.stringify(await page.evaluate(() => globalThis.sliccLinux.box.info))}`
  );
  assert.equal(cold.stderr, '');
  assert.equal(cold.stdout, 'hello from aarch64 linux, 3 args\n');
  assert.equal(cold.status, 0);

  const warm = [];
  for (let i = 0; i < 5; i++) warm.push((await sh(page, 'linux ./elf-tool exit 0')).ms);
  const runs = await page.evaluate(() => globalThis.sliccLinux.runs.map((r) => r.spawnMs));
  t.diagnostic(`warm: ${warm.join(', ')} ms end to end; guest spawn ${runs.join(', ')} ms`);

  const pwd = await sh(
    page,
    'linux ./elf-tool pwd; linux ./elf-tool env HOME; linux ./elf-tool ids'
  );
  assert.equal(pwd.stdout, '/home\n/root\nuid=0 gid=0\n');

  const uname = await sh(page, 'linux uname -m');
  assert.equal(uname.stdout, 'aarch64\n');
});

test('execs an ELF from bash as if it were native (binfmt magic)', {
  skip: !TARBALL && 'needs SLICC_KERNEL_TARBALL (slicc-kernel spike/unkernel-rosetta)',
}, async (t) => {
  const page = await bootSeven(t);
  const hello = await sh(page, './elf-tool hello x');
  assert.equal(hello.stdout, 'hello from aarch64 linux, 2 args\n', hello.stderr);

  const args = await sh(page, '/home/elf-tool args "with space" two');
  assert.equal(args.stdout, '0=/home/elf-tool\n1=args\n2=with space\n3=two\n');

  const relative = await sh(page, './elf-tool args');
  assert.equal(relative.stdout, '0=./elf-tool\n1=args\n');

  const status = await sh(page, './elf-tool exit 7; echo "status=$?"');
  assert.equal(status.stdout, 'status=7\n');

  const piped = await sh(page, 'printf "hi\\nthere\\n" | ./elf-tool cat | tr a-z A-Z');
  assert.equal(piped.stdout, 'HI\nTHERE\n');

  const big = await sh(page, 'seq 1 200000 | ./elf-tool cat | wc -l');
  assert.equal(big.stdout.trim(), '200000');

  const streams = await sh(page, './elf-tool stderr 2>/tmp/err; echo "status=$?"; cat /tmp/err');
  assert.equal(streams.stdout, 'to stdout\nstatus=3\nto stderr\n');

  const killed = await sh(page, './elf-tool kill 15; echo "status=$?"');
  assert.equal(killed.stdout, 'status=143\n');

  const trapped = await sh(
    page,
    './elf-tool trap & sleep 3; kill -TERM $!; wait $!; echo "status=$?"'
  );
  assert.equal(trapped.stdout, 'trapping\ncaught 15\nstatus=42\n');

  const copied = await sh(
    page,
    'linux cp /bin/busybox /home/busybox && ln -sf busybox /home/uname && ./uname -m && ./busybox echo dynamic'
  );
  assert.equal(copied.stdout, 'aarch64\ndynamic\n', copied.stderr);

  const x86 = await sh(page, './elf-tool-x86_64 hello; echo "status=$?"');
  assert.equal(x86.stdout, 'status=126\n');
  assert.match(x86.stderr, /x86_64 ELF; the Linux box runs aarch64 programs only/);

  await run(page, './elf-tool tty');
  await shows(page, 'tty=1 cols=');
  await run(page, './elf-tool sleep 600');
  await shows(page, 'sleeping 600');
  await new Promise((resolve) => setTimeout(resolve, 500));
  await page.press('c', 'ctrl');
  await page.within(30000, () => {
    const { dock } = document.querySelector('slicc-app');
    const id = dock.api.panels
      .map((panel) => panel.id)
      .findLast((id) => id.startsWith('terminal:'));
    const text = dock.content(id).screen.textContent;
    const tail = text.slice(text.lastIndexOf('sleeping 600'));
    return tail.includes('^C') && tail.includes('slicc:/home#');
  });
  await run(page, 'echo "after=$?"');
  await shows(page, 'after=130');
  t.diagnostic((await screen(page)).trim().slice(-300));
});
