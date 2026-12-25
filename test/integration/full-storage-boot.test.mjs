import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { after, test } from 'node:test';
import { GUESTS_GID } from '../../src/seed/guest-folders.js';
import { eventually, ready } from './bios.mjs';
import { launch } from './chrome.mjs';

const chrome = await launch({ tools: false });
after(() => chrome.close());

test('with localStorage full before the first boot, the owner tab keeps no sudo gid, still names it in its vault hello, installs the local link and reaches the shell', async (t) => {
  const page = await chrome.page(t);
  chrome.overrides.set('/full.html', '<!doctype html><title>full localStorage</title>');
  await page.goto('/full.html');
  const quota = await page.evaluate(() => {
    let used = '';
    for (let size = 8 * 1024 * 1024; size >= 1; size /= 2) {
      const next = used + 'q'.repeat(size);
      try {
        localStorage.setItem('test.quota', next);
        used = next;
      } catch (error) {
        if (error.name !== 'QuotaExceededError') throw error;
      }
    }
    try {
      localStorage.setItem('test.no-room', '1');
      return 'not full';
    } catch (error) {
      return error.name;
    }
  });
  assert.equal(quota, 'QuotaExceededError');
  const hellos = chrome.vault.log.length;
  await page.goto('/');
  await ready(page, undefined, { tools: false });
  assert.deepEqual(
    await page.evaluate(() => {
      let quota = null;
      try {
        localStorage.setItem('test.no-room', '1');
        localStorage.removeItem('test.no-room');
      } catch (error) {
        quota = error.name;
      }
      return {
        quota,
        gid: localStorage.getItem('slicc-os.vault-sudo-gid'),
        link: typeof globalThis.sliccLinkReceive,
        role: document.querySelector('slicc-app')?.model?.tabs?.state().role,
      };
    }),
    { quota: 'QuotaExceededError', gid: null, link: 'function', role: 'owner' }
  );
  await eventually(() =>
    assert.ok(
      chrome.vault.log
        .slice(hellos)
        .some(
          (entry) =>
            entry.op === 'hello' && entry.role === 'page' && Number.isInteger(entry.sudoGid)
        ),
      JSON.stringify(chrome.vault.log.slice(hellos).filter((entry) => entry.op === 'hello'))
    )
  );
  assert.ok(
    !page.errors.some((line) => line.includes('slicc-os.vault-sudo-gid')),
    page.errors.join('\n')
  );
});

const OVER = 50_000_000;
const NOTICE = 'This browser’s storage is full';
const STALE_MS = 2 * 60 * 1000;
const CHANGES_MODE = 'm=$(stat -c %a /root/full); chmod $((m ^ 1)) /root/full';

async function filled(t, served = {}) {
  const page = await chrome.page(t);
  for (const [path, body] of Object.entries(served)) chrome.overrides.set(path, body);
  await page.init('() => { globalThis.sliccKernelDebug = true; }');
  await page.goto('/');
  await ready(page, undefined, { tools: false });
  const { origin } = new URL(chrome.url);
  const quota = (quotaSize) => page.send('Storage.overrideQuotaForOrigin', { origin, quotaSize });
  t.after(() => quota().catch(() => undefined));
  const run = async (line) => {
    await page.until(() => typeof globalThis.sliccKernelClient === 'function');
    return page.evaluate(root, line);
  };
  return {
    page,
    run,
    room: () => quota(),
    async full() {
      const usage = await page.evaluate(async () => (await navigator.storage.estimate()).usage);
      await quota(usage - OVER);
      await page.within(
        STALE_MS,
        `async () => (await (${root})(${JSON.stringify(CHANGES_MODE)})) !== 0`
      );
    },
  };
}

async function root(line) {
  const client = await globalThis.sliccKernelClient();
  const { status } = await client.run(['bash', '-c', line], { cwd: '/' });
  await client.close();
  return status;
}

const PLACES =
  '/ /dev/shm /etc /etc/group /etc/passwd /etc/sudoers /etc/sudoers.d /home /home/cone /mnt /opt /root /root/kept /run /srv /tmp /var /var/lib /var/lib/slicc /var/log /var/spool/cron /var/spool/cron/crontabs';

async function rights(places) {
  const client = await globalThis.sliccKernelClient();
  const said = async (line, user) => {
    const { stdout, stderr } = await client.run(['bash', '-c', line], { cwd: '/', user });
    return (stdout + stderr).trim().split('\n');
  };
  try {
    return {
      places: await said(`stat -c '%n %a %u:%g' ${places}`, 'root'),
      cone: await said('umask; ls /root; cat /root/kept; ls -d /tmp ~', 'cone'),
    };
  } finally {
    await client.close();
  }
}

const FULL =
  'This browser’s storage is full, so SLICC can’t start. Your files are still here. Make room outside SLICC, for example by deleting files on this device, then reload.';
const told = (title) =>
  document
    .querySelector('slicc-app')
    ?.model?.notices?.list()
    .some((notice) => notice.title === title);

test('when the browser’s storage is full, SLICC starts the installed version from its address and after a reload, every folder keeps its rights, a notice says so and root can delete files, and the notice is gone after a start with room', async (t) => {
  const { page, run, room, full } = await filled(t);
  const big = 'for n in 1 2; do head -c 1000000 /dev/zero > /root/$n; done';
  assert.equal(await run(`${big}; echo kept > /root/kept; : > /root/full`), 0);
  await page.reload();
  await ready(page, undefined, { tools: false });
  assert.equal(await run('true'), 0);
  const before = await page.evaluate(rights, PLACES);
  t.diagnostic(JSON.stringify(before));
  const listed = before.places.join('\n');
  assert.ok(before.places.includes(`/tmp 1707 0:${GUESTS_GID}`), listed);
  assert.ok(!listed.includes('stat:'), listed);
  assert.equal(before.cone[0], '0077');
  await full();
  for (const [n, start] of [
    [1, () => page.goto('/')],
    [2, () => page.reload()],
  ]) {
    await start();
    await ready(page, undefined, { tools: false });
    await page.until(told, NOTICE);
    assert.notEqual(await run(CHANGES_MODE), 0, 'the browser stores metadata again');
    assert.deepEqual(await page.evaluate(rights, PLACES), before);
    assert.equal(await run(`rm /root/${n} && [ ! -e /root/${n} ]`), 0);
  }
  await room();
  await page.goto('/');
  await ready(page, undefined, { tools: false });
  const after = '[ ! -e /root/1 ] && [ ! -e /root/2 ] && [ "$(cat /root/kept)" = kept ]';
  assert.equal(await run(`${after} && echo new > /root/new`), 0);
  assert.ok(!(await page.evaluate(told, NOTICE)));
});

test('when SLICC starts but has no room to write its files, a notice says so and root can delete files, and the notice is gone after a start with room', async (t) => {
  const profile = await readFile(new URL('../../src/seed/profile.js', import.meta.url), 'utf8');
  const writes = 'export async function installProfile(root, { text, write }) {\n';
  assert.equal(profile.split(writes).length, 2, 'profile.js exports installProfile');
  const refused = "  throw Object.assign(new Error('ENOSPC: modeled'), { code: 'ENOSPC' });\n";
  const served = { '/seed/profile.js': profile.replace(writes, writes + refused) };
  const { page, run } = await filled(t, served);
  await page.until(told, NOTICE);
  assert.equal(await run('echo big > /root/big && rm /root/big'), 0);
  chrome.overrides.delete('/seed/profile.js');
  await page.goto('/');
  await ready(page, undefined, { tools: false });
  assert.ok(!(await page.evaluate(told, NOTICE)));
});

test('when the browser’s storage is full and the installed version isn’t complete, the BIOS says so and what to do, and Try again starts SLICC once there is room', async (t) => {
  const { page, run, room, full } = await filled(t);
  assert.equal(await run(': > /root/full'), 0);
  await page.evaluate(async () => {
    let dir = await navigator.storage.getDirectory();
    for (const part of ['var', 'lib', 'slicc']) dir = await dir.getDirectoryHandle(part);
    await dir.removeEntry('pnpm-lock.yaml');
  });
  await full();
  await page.goto('/');
  await page.until(() => document.querySelector('.splash')?.dataset.state === 'failed');
  const said = await page.evaluate(() => {
    const step = document.querySelector('[data-step][data-state="failed"]');
    return {
      step: step.querySelector('output').value,
      detail: document.querySelector('.detail').textContent,
      retry: [...document.querySelectorAll('.retry')].every((button) => !button.hidden),
    };
  });
  assert.deepEqual(said, { step: FULL, detail: FULL, retry: true });
  await room();
  await page.evaluate(() => document.querySelector('.diagnostics .retry').click());
  await ready(page, undefined, { tools: false });
});
