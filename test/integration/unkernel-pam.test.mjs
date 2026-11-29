import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { after, test } from 'node:test';
import { gunzipSync } from 'node:zlib';
import { boot } from './bios.mjs';
import { launch } from './chrome.mjs';

const chrome = await launch({ tools: false });
after(() => chrome.close());

const BOOT = 300000;
const MODULE = '/var/lib/unkernel/pam_slicc.so';
const APKS = '/var/lib/unkernel/apk';
const ALPINE = 'https://dl-cdn.alpinelinux.org/alpine/v3.24';
const SUDO_RS = ['sudo-rs', 'linux-pam', 'libgcc', 'utmps-libs', 'skalibs-libs', 'tzdata'];

function tarFile(bytes, wanted) {
  for (let at = 0; at + 512 <= bytes.length; ) {
    const name = bytes
      .subarray(at, at + 100)
      .toString('utf8')
      .replace(/\0.*$/s, '');
    const size = Number.parseInt(bytes.subarray(at + 124, at + 136).toString('utf8'), 8) || 0;
    if (name === wanted) return bytes.subarray(at + 512, at + 512 + size).toString('utf8');
    at += 512 + Math.ceil(size / 512) * 512;
  }
  return '';
}

async function alpinePackages(names) {
  const versions = new Map();
  for (const repo of ['main', 'community']) {
    const index = await fetch(`${ALPINE}/${repo}/aarch64/APKINDEX.tar.gz`);
    const text = tarFile(gunzipSync(Buffer.from(await index.arrayBuffer())), 'APKINDEX');
    for (const block of text.split('\n\n')) {
      const field = (key) => block.match(new RegExp(`^${key}:(.*)$`, 'm'))?.[1];
      if (names.includes(field('P'))) versions.set(field('P'), { repo, version: field('V') });
    }
  }
  return Promise.all(
    names.map(async (name) => {
      const { repo, version } = versions.get(name);
      const response = await fetch(`${ALPINE}/${repo}/aarch64/${name}-${version}.apk`);
      assert.equal(response.ok, true, `${name}-${version}.apk: ${response.status}`);
      return { path: `${APKS}/${name}.apk`, bytes: Buffer.from(await response.arrayBuffer()) };
    })
  );
}

async function writeOpfs(page, files) {
  for (const { path, bytes } of files)
    await page.evaluate(
      async (path, base64) => {
        const names = path.split('/').filter(Boolean);
        let dir = await navigator.storage.getDirectory();
        for (const name of names.slice(0, -1))
          dir = await dir.getDirectoryHandle(name, { create: true });
        const writable = await (
          await dir.getFileHandle(names.at(-1), { create: true })
        ).createWritable();
        await writable.write(Uint8Array.from(atob(base64), (c) => c.charCodeAt(0)));
        await writable.close();
      },
      path,
      bytes.toString('base64')
    );
}
const fixture = (triple) =>
  readFile(new URL(`fixtures/pam-slicc/${triple}/security/pam_slicc.so`, import.meta.url));

const TRIPLE = { debian: 'aarch64-linux-gnu', alpine: 'aarch64-linux-musl' };

async function bootGuest(page, distro, { extra = '', files = [] } = {}) {
  await boot(page);
  await writeOpfs(page, [{ path: MODULE, bytes: await fixture(TRIPLE[distro]) }, ...files]);
  await page.goto(
    `/os/unkernel.html?distro=${distro}&worker=0&data=0&net=off&mount=0&pam=opfs:${MODULE}${extra}`
  );
  await page.within(BOOT, () =>
    Boolean(globalThis.sliccUnkernel?.vm || globalThis.sliccUnkernel?.error)
  );
  const failed = await page.evaluate(() => globalThis.sliccUnkernel.error ?? null);
  assert.equal(failed, null, failed ?? '');
  const pam = await page.evaluate(() => {
    const { state, installed, ms, error } = globalThis.sliccUnkernel.pam;
    return { state, installed, ms, error };
  });
  assert.equal(pam.state, 'on', pam.error);
  return pam;
}

function start(page, key, file, args) {
  return page.evaluate(
    (key, file, args) => {
      globalThis.sudoRuns ??= {};
      const run = { done: false };
      globalThis.sudoRuns[key] = run;
      run.promise = globalThis.sliccUnkernel.vm.exec(file, args).then((result) => {
        run.done = true;
        run.result = result;
        return result;
      });
    },
    key,
    file,
    args
  );
}

const finished = (page, key) =>
  page.within(
    120000,
    (key) => globalThis.sudoRuns[key].done && globalThis.sudoRuns[key].result,
    key
  );

const pending = (page, count) =>
  page.within(
    60000,
    (count) => {
      const list = document.querySelector('slicc-app').model.approvals.list();
      return list.length === count && list;
    },
    count
  );

const find = (selector) => {
  const walk = (root) => {
    const found = root.querySelector(selector);
    if (found) return found;
    for (const element of root.querySelectorAll('*')) {
      const inner = element.shadowRoot && walk(element.shadowRoot);
      if (inner) return inner;
    }
    return null;
  };
  return walk(document);
};

function click(page, id, decision) {
  return page.within(
    30000,
    new Function(
      'id',
      'decision',
      `const list = document.querySelector('slicc-app').model.approvals.list();
      if (!list.some((item) => item.id === id)) return true;
      const dialog = (${find})('slicc-approvals')?.shadowRoot?.querySelector('dialog[data-approval="' + id + '"]');
      dialog?.querySelector('[data-action="full-command"][aria-expanded="false"]')?.click();
      dialog?.querySelector('[data-command], [data-summary]')?.scrollIntoView({ block: 'end' });
      dialog?.querySelector('[data-action="' + decision + '"]')?.click();
      return false;`
    ),
    id,
    decision
  );
}

const exec = (page, file, args, options = {}) =>
  page.evaluate(
    (file, args, options) => globalThis.sliccUnkernel.vm.exec(file, args, options),
    file,
    args,
    options
  );

test('sudo in the Debian guest asks seven approvals panel through pam_slicc over vsock', async (t) => {
  const page = await chrome.page(t);
  const pam = await bootGuest(page, 'debian');
  t.diagnostic(`pam_slicc installed in ${pam.ms} ms: ${JSON.stringify(pam.installed)}`);

  const passwordless = await exec(page, 'sudo', ['-n', 'true']);
  assert.notEqual(passwordless.exitCode, 0, 'the image no longer has passwordless sudo');

  const asked = Date.now();
  await start(page, 'approve', 'sudo', ['id', '-u']);
  const [item] = await pending(page, 1);
  t.diagnostic(`asked in ${Date.now() - asked} ms: ${JSON.stringify(item)}`);
  assert.equal(item.kind, 'sudo');
  assert.equal(item.command, 'id -u');
  assert.equal(item.target, 'root');
  assert.equal(item.cwd, '/home/user');
  assert.deepEqual(item.requester, { kind: 'user', name: 'user', where: 'the Linux guest' });
  await new Promise((resolve) => setTimeout(resolve, 1000));
  assert.equal(await page.evaluate(() => globalThis.sudoRuns.approve.done), false);
  await click(page, item.id, 'once');
  const approved = await finished(page, 'approve');
  assert.equal(approved.exitCode, 0, approved.stderr);
  assert.equal(approved.stdout, '0\n');
  assert.match(approved.stderr, /waiting for approval in the browser/);

  await start(page, 'deny', 'sudo', ['id', '-u']);
  const [denied] = await pending(page, 1);
  await click(page, denied.id, 'deny');
  const refused = await finished(page, 'deny');
  assert.notEqual(refused.exitCode, 0);
  assert.equal(refused.stdout, '');
  assert.match(refused.stderr, /sudo: approval denied/);

  const history = await page.evaluate(() =>
    document
      .querySelector('slicc-app')
      .model.approvals.history()
      .map((record) => record.state)
  );
  assert.deepEqual(history, ['rejected', 'approved']);
});

test('pam_slicc: forged requests, Ctrl-C, concurrent requests and the tty timestamp', async (t) => {
  const page = await chrome.page(t);
  await bootGuest(page, 'debian');

  const forged = await exec(page, 'sh', [
    '-c',
    `printf '{"v":1,"op":"auth","service":"sudo","argv":["x"]}' | kwbox vsock connect 7117`,
  ]);
  assert.match(forged.stdout, /refused: port \d+ isn't reserved/);
  assert.equal(await page.evaluate(() => globalThis.sliccUnkernel.pam.bridge.counts.refused), 1);

  await page.evaluate(async () => {
    const pty = await globalThis.sliccUnkernel.vm.spawn('bash', ['-l']);
    globalThis.pty = { pty, out: '' };
    const decoder = new TextDecoder();
    void pty.output.pipeTo(
      new WritableStream({
        write: (bytes) => {
          globalThis.pty.out += decoder.decode(bytes);
        },
      })
    );
  });
  const type = (text) => page.evaluate((text) => globalThis.pty.pty.write(text), text);
  const shown = (text) => page.within(60000, (text) => globalThis.pty.out.includes(text), text);

  await type('sudo id -u; echo first=$((40+1))\n');
  await pending(page, 1);
  await type('\x03');
  await shown('sudo: the request was withdrawn');
  await pending(page, 0);
  const withdrawn = await page.evaluate(
    () => document.querySelector('slicc-app').model.approvals.history()[0]
  );
  assert.equal(withdrawn.state, 'withdrawn');

  await type('sudo id -u; echo second=$((40+2))\n');
  const [stamped] = await pending(page, 1);
  await click(page, stamped.id, 'once');
  await shown('second=42');
  await type('sudo whoami; echo third=$((40+3))\n');
  await shown('third=43');
  assert.equal(await page.evaluate(() => globalThis.sliccUnkernel.pam.bridge.counts.stamped), 1);
  assert.match(await page.evaluate(() => globalThis.pty.out), /root\r\nthird=43/);

  await type('(sudo -k id -u & sudo -k whoami & wait); echo both=$((40+4))\n');
  const both = await pending(page, 2);
  const commands = both.map((item) => item.command).sort();
  assert.deepEqual(commands, ['id -u', 'whoami']);
  for (let i = 0; i < 2; i += 1) {
    const id = await page.within(
      30000,
      new Function(
        `return (${find})('slicc-approvals')?.shadowRoot?.querySelector('dialog[data-approval]')?.dataset.approval;`
      )
    );
    const item = both.find((entry) => entry.id === id);
    await click(page, id, item.command === 'whoami' ? 'deny' : 'once');
    await pending(page, 1 - i);
  }
  await shown('both=44');
  const out = await page.evaluate(() => globalThis.pty.out);
  assert.match(out, /sudo: approval denied/);
  t.diagnostic(out.slice(-600));
});

test('sudo-rs on Alpine asks the browser through the musl pam_slicc', async (t) => {
  const page = await chrome.page(t);
  const files = await alpinePackages(SUDO_RS);
  const pam = await bootGuest(page, 'alpine', { extra: `&apks=opfs:${APKS}`, files });
  t.diagnostic(`sudo-rs and pam_slicc installed in ${pam.ms} ms: ${JSON.stringify(pam.installed)}`);
  assert.equal(pam.installed.sudo, 'sudo-rs');

  const doas = await exec(page, 'doas', ['true']);
  assert.notEqual(doas.exitCode, 0, 'doas no longer lets user in without asking');

  await start(page, 'alpine', 'sudo', ['id', '-u']);
  const [item] = await pending(page, 1);
  assert.equal(item.command, 'id -u');
  await click(page, item.id, 'once');
  const approved = await finished(page, 'alpine');
  assert.equal(approved.exitCode, 0, approved.stderr);
  assert.equal(approved.stdout, '0\n');

  await start(page, 'alpine-deny', 'sudo', ['id', '-u']);
  const [denied] = await pending(page, 1);
  await click(page, denied.id, 'deny');
  const refused = await finished(page, 'alpine-deny');
  assert.notEqual(refused.exitCode, 0);
  assert.equal(refused.stdout, '');
});
