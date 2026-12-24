import assert from 'node:assert/strict';
import { createInterface } from 'node:readline';
import { test } from 'node:test';
import { boot, ready } from './bios.mjs';
import { attach } from './cli.mjs';
import { chrome, cli, shell } from './link-fixture.mjs';

test('the real slicc CLI shares a folder: the kernel mounts <device>/<name> over the link, reads, writes, and sees host edits', {
  skip: !cli,
}, async (t) => {
  const { mkdtemp, readFile, writeFile } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const dir = await mkdtemp(join(tmpdir(), 'link-fs-'));
  await writeFile(join(dir, 'hello.txt'), 'from the host\n');
  const page = await chrome.page(t);
  await boot(page);
  await ready(page);
  const node = attach(
    cli,
    ['--signal', 'stdio', '--name', 'ref-node', '--no-kernel', '--mount', `${dir}:proj`],
    {
      stdio: ['pipe', 'pipe', 'inherit'],
    }
  );
  t.after(() => node.kill());
  await page.expose('sliccLinkSend', (message) => node.stdin.write(`${JSON.stringify(message)}\n`));
  createInterface({ input: node.stdout }).on('line', (line) =>
    page.evaluate((line) => globalThis.sliccLinkReceive(line), line).catch(() => {})
  );
  await page.until(() =>
    document
      .querySelector('slicc-app')
      .model.network.status()
      .links?.devices.some((d) => d.state === 'connected')
  );
  const mounted = await shell(
    page,
    '{ mkdir -p /mnt/proj && mount -t hostfs ref-node/proj /mnt/proj && cat /mnt/proj/hello.txt && echo written > /mnt/proj/w.txt && ls /mnt/proj; }',
    'fs-mount'
  );
  assert.deepEqual(mounted, { code: '0', out: 'from the host\nhello.txt\nw.txt' });
  assert.equal(await readFile(join(dir, 'w.txt'), 'utf8'), 'written\n');
  await writeFile(join(dir, 'hello.txt'), 'edited on the host\n');
  let seen;
  for (let i = 0; i < 20; i += 1) {
    seen = await shell(page, 'cat /mnt/proj/hello.txt', `fs-edit-${i}`);
    if (seen.out === 'edited on the host') break;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  assert.equal(seen.out, 'edited on the host');
  const unknown = await shell(
    page,
    '{ mkdir -p /mnt/x && mount -t hostfs ref-node/nope /mnt/x; }',
    'fs-nope'
  );
  assert.notEqual(unknown.code, '0');
  const ro = await shell(
    page,
    'mkdir -p /mnt/ro && mount -t hostfs -o ro ref-node/proj /mnt/ro && { echo x > /mnt/ro/x.txt; echo "write $?"; }',
    'fs-ro'
  );
  assert.match(ro.out, /write [1-9]/);
});

test('a remembered linked folder mounted before its CLI links fills in when the CLI arrives', {
  skip: !cli,
}, async (t) => {
  const { mkdtemp, writeFile } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const dir = await mkdtemp(join(tmpdir(), 'link-fs-later-'));
  await writeFile(join(dir, 'hello.txt'), 'remembered\n');
  const page = await chrome.page(t);
  await boot(page);
  await ready(page);
  await page.evaluate(() =>
    localStorage.setItem(
      'slicc-os.mounts',
      JSON.stringify([
        { type: 'hostfs', source: 'ref-node/proj', target: '/mnt/proj', options: {} },
      ])
    )
  );
  await page.reload();
  await ready(page);
  await page.until(() =>
    document.querySelector('slicc-app').model.files.mounts().includes('/mnt/proj')
  );
  const before = await shell(page, 'grep -c " /mnt/proj " /proc/mounts', 'fs-later-before');
  assert.equal(before.out, '1');
  const node = attach(
    cli,
    ['--signal', 'stdio', '--name', 'ref-node', '--no-kernel', '--mount', `${dir}:proj`],
    { stdio: ['pipe', 'pipe', 'inherit'] }
  );
  t.after(() => node.kill());
  await page.expose('sliccLinkSend', (message) => node.stdin.write(`${JSON.stringify(message)}\n`));
  createInterface({ input: node.stdout }).on('line', (line) =>
    page.evaluate((line) => globalThis.sliccLinkReceive(line), line).catch(() => {})
  );
  let seen;
  for (let i = 0; i < 80; i += 1) {
    seen = await shell(page, 'cat /mnt/proj/hello.txt 2>&1', `fs-later-${i}`);
    if (seen.out === 'remembered') break;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  assert.equal(seen.out, 'remembered');
});

test('the real slicc CLI lists its folders on its device row, and Mount and Eject mount one at /mnt/<device>/<name>, where root can create files in subfolders too', {
  skip: !cli,
}, async (t) => {
  const { mkdir, mkdtemp, readFile, writeFile } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const dir = await mkdtemp(join(tmpdir(), 'link-row-'));
  await writeFile(join(dir, 'hello.txt'), 'from the row\n');
  await mkdir(join(dir, 'sub'));
  const page = await chrome.page(t);
  await boot(page);
  await ready(page);
  const node = attach(
    cli,
    [
      '--signal',
      'stdio',
      '--name',
      'ref-node',
      '--no-kernel',
      '--mount',
      `${dir}:proj`,
      '--mount',
      `${dir}:archive:ro`,
    ],
    { stdio: ['pipe', 'pipe', 'inherit'] }
  );
  t.after(() => node.kill());
  await page.expose('sliccLinkSend', (message) => node.stdin.write(`${JSON.stringify(message)}\n`));
  createInterface({ input: node.stdout }).on('line', (line) =>
    page.evaluate((line) => globalThis.sliccLinkReceive(line), line).catch(() => {})
  );
  const row = () =>
    page.evaluate(
      () =>
        document.querySelector('slicc-app').model.network.status().links?.devices[0]?.folders ??
        null
    );
  await page.until(
    () =>
      document.querySelector('slicc-app').model.network.status().links?.devices[0]?.folders
        ?.length === 2
  );
  assert.deepEqual(await row(), [
    { name: 'proj', source: 'ref-node/proj', readonly: false },
    { name: 'archive', source: 'ref-node/archive', readonly: true },
  ]);
  const target = await page.evaluate(() =>
    document.querySelector('slicc-app').model.network.mountFolder('ref-node/proj')
  );
  assert.equal(target, '/mnt/ref-node/proj');
  assert.deepEqual(await shell(page, 'cat /mnt/ref-node/proj/hello.txt', 'row-read'), {
    code: '0',
    out: 'from the row',
  });
  assert.deepEqual(
    await shell(
      page,
      "{ sudo -u cone cat /mnt/ref-node/proj/hello.txt && stat -c '%a %U' /mnt /mnt/ref-node; }",
      'row-cone'
    ),
    { code: '0', out: 'from the row\n750 root\n755 root' }
  );
  assert.deepEqual(
    await shell(
      page,
      '{ id -un && cd /mnt/ref-node/proj/sub && stat -c %U . && echo from root > new.txt && mkdir deep && cp new.txt deep/copy.txt; }',
      'row-root'
    ),
    { code: '0', out: 'root\ncone' }
  );
  assert.equal(await readFile(join(dir, 'sub', 'new.txt'), 'utf8'), 'from root\n');
  assert.equal(await readFile(join(dir, 'sub', 'deep', 'copy.txt'), 'utf8'), 'from root\n');
  assert.deepEqual(
    await shell(
      page,
      'sudo -u nobody cat /mnt/ref-node/proj/hello.txt 2>&1 | grep -c "Permission denied"',
      'row-nobody'
    ),
    { code: '0', out: '1' }
  );
  await page.until(
    () =>
      document.querySelector('slicc-app').model.network.status().links.devices[0].folders[0].mounted
  );
  assert.equal((await row())[0].mounted, '/mnt/ref-node/proj');
  assert.deepEqual(
    await page.evaluate(() => document.querySelector('slicc-app').model.files.mountInfo()),
    [{ target: '/mnt/ref-node/proj', source: 'ref-node/proj', type: 'hostfs' }]
  );
  await page.evaluate(() =>
    document.querySelector('slicc-app').model.network.ejectFolder('ref-node/proj')
  );
  await page.until(
    () =>
      !document.querySelector('slicc-app').model.network.status().links.devices[0].folders[0]
        .mounted
  );
  await assert.rejects(
    page.evaluate(() =>
      document.querySelector('slicc-app').model.network.ejectFolder('ref-node/proj')
    ),
    /not mounted/
  );
  assert.deepEqual(await shell(page, "stat -c '%a %U %G' /mnt/ref-node/proj", 'row-point'), {
    code: '0',
    out: '755 cone cone',
  });
});
