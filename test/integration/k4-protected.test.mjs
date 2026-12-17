import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ready, run, screen, shows } from './bios.mjs';
import { bootIn, chrome, logged, read, rootShell, shoot } from './k4-fixture.mjs';

const PLANTED = 400;

function tarHeader(name, { type = '0', size = 0, link = '' } = {}) {
  const block = Buffer.alloc(512);
  const field = (offset, length, value) => block.write(value, offset, length, 'ascii');
  const octal = (offset, length, value) =>
    field(offset, length, `${value.toString(8).padStart(length - 1, '0')}\0`);
  field(0, 100, name);
  octal(100, 8, type === '2' ? 0o777 : 0o644);
  octal(108, 8, 0);
  octal(116, 8, 0);
  octal(124, 12, size);
  octal(136, 12, 1700000000);
  field(148, 8, '        ');
  field(156, 1, type);
  field(157, 100, link);
  field(257, 6, 'ustar\0');
  field(263, 2, '00');
  let sum = 0;
  for (const byte of block) sum += byte;
  field(148, 8, `${sum.toString(8).padStart(6, '0')}\0 `);
  return block;
}

function linksTar(names, target) {
  return Buffer.concat([
    ...names.map((name) => tarHeader(name, { type: '2', link: target })),
    Buffer.alloc(1024),
  ]);
}

test('seven’s code paths are read-only to root and cones, installs still write them, and remembered mounts on them are dropped', async (t) => {
  const page = await chrome.page(t);
  await bootIn(page, 'enforce');
  await page.within(5 * 60 * 1000, async () => {
    let dir = await navigator.storage.getDirectory();
    try {
      for (const part of ['var', 'lib', 'slicc', 'agent']) dir = await dir.getDirectoryHandle(part);
      await dir.getFileHandle('pnpm-lock.yaml');
      return true;
    } catch {
      return false;
    }
  });
  const agentRow = await page.evaluate(() =>
    document
      .querySelector('slicc-app')
      .model.updates.list()
      .find((item) => item.id === 'agent')
  );
  assert.notEqual(agentRow.state, 'failed', agentRow.error);
  assert.ok(await read(page, 'opt/agent/node_modules/.modules.yaml'));

  await run(
    page,
    'clear; touch /opt/agent/x; echo agent=$?; touch /os/x; echo os=$?; mount -t fsa none /opt; echo opt=$?; sudo -u cone touch /opt/agent/x; echo cone=$?; echo root-$((40 + 2))'
  );
  await shows(page, 'root-42');
  const text = await screen(page);
  assert.match(text, /Read-only file system/);
  assert.match(text, /agent=1/);
  assert.match(text, /os=1/);
  assert.match(text, /opt=[1-9]/);
  assert.match(text, /cone=1/);

  await page.evaluate(() => {
    localStorage.setItem(
      'slicc-os.mounts',
      JSON.stringify([
        { type: 'hostfs', source: 'one', target: '/opt' },
        { type: 'hostfs', source: 'two', target: '/opt/agent/deep' },
        { type: 'hostfs', source: 'three', target: '/mnt/kept' },
      ])
    );
  });
  await page.reload();
  await ready(page, rootShell);
  const kept = await page.evaluate(() =>
    JSON.parse(localStorage.getItem('slicc-os.mounts')).map(({ target }) => target)
  );
  assert.deepEqual(kept, ['/mnt/kept']);
  const notice = await page.evaluate(() =>
    document
      .querySelector('slicc-app')
      .model.notices.list()
      .find(({ id }) => id.startsWith('mounts-protected:'))
  );
  assert.equal(notice.title, 'Some remembered folders weren’t mounted');
  assert.equal(
    notice.body,
    'SLICC keeps its own code in /opt, so it no longer mounts folders there. Not mounted: /opt, /opt/agent/deep. Mount them somewhere else, such as /mnt.'
  );
  await shoot(page, 'mount-notice');
});

test('report: a write to a protected tree goes through and is logged as a would-be protect hit', async (t) => {
  const page = await chrome.page(t);
  await bootIn(page, 'report');
  await run(page, 'clear; touch /os/x; echo os=$?; echo wrote-$((40 + 2))');
  await shows(page, 'wrote-42');
  assert.match(await screen(page), /os=0/);
  const [hit] = await logged(page, '/os/x');
  assert.equal(hit.op, 'protect');
  assert.equal(hit.errno, 'EROFS');
  assert.equal(hit.mode, 'report');
  await run(page, 'clear; slicc-denials | grep -A3 "by op:"; echo summed-$?');
  await shows(page, 'summed-0');
  assert.match(await screen(page), /by op:\s+\d+\s+\w+/);
  assert.match(await screen(page), /\d+\s+protect/);
  assert.deepEqual(page.errors, []);
});

test('enforce: slicc-denials run as root leaves a file a cone links into /tmp alone', async (t) => {
  const page = await chrome.page(t);
  await bootIn(page, 'enforce');
  await run(page, `clear; echo "pid=$(sh -c 'echo $$')-$((40 + 2))"`);
  await shows(page, '-42');
  const pid = Number(/pid=(\d+)-42/.exec(await screen(page))[1]);
  const names = Array.from({ length: PLANTED }, (_, i) => `slicc-denials.${pid + 1 + i}`);
  await page.evaluate(async (encoded) => {
    let dir = await navigator.storage.getDirectory();
    dir = await dir.getDirectoryHandle('root', { create: true });
    const writable = await (
      await dir.getFileHandle('links.tar', { create: true })
    ).createWritable();
    await writable.write(Uint8Array.from(atob(encoded), (c) => c.charCodeAt(0)));
    await writable.close();
  }, linksTar(names, '/root/target').toString('base64'));
  await run(
    page,
    "clear; echo intact > /root/target; chmod 600 /root/target; sudo -u cone tar xf - -C /tmp < /root/links.tar; echo untar=$?; slicc-denials > /dev/null; echo summary=$?; echo target=$(cat /root/target); echo planted=$(ls /tmp | grep -c '^slicc-denials[.]'); echo done-$((40 + 2))"
  );
  await shows(page, 'done-42');
  const text = await screen(page);
  assert.match(text, /untar=0/);
  assert.match(text, /summary=0/);
  assert.match(text, /target=intact/);
  assert.match(text, new RegExp(`planted=${PLANTED}\\b`));
  assert.deepEqual(page.errors, []);
});
