import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { test } from 'node:test';
import { agentUp, ready } from './bios.mjs';
import { attach, CLI } from './cli.mjs';
import { bash, COPIES, dream, dreamer, ended, sh, willDream } from './dreams-fixture.mjs';

const BIG = 'x'.repeat(16 * 1024 * 1024);

const CASELESS = `set -e
run() { if [ "$(id -u)" = 0 ]; then "$@"; else sudo -n "$@"; fi; }
PATH=$PATH:/usr/sbin:/sbin
truncate -s 128M "$1/image" && mkdir "$1/disk"
mkfs.ext4 -q -O casefold -E encoding=utf8 "$1/image"
run mount -o loop "$1/image" "$1/disk"
run chown "$(id -u):$(id -g)" "$1/disk"
mkdir "$1/disk/caseless" && chattr +F "$1/disk/caseless"
: > "$1/disk/caseless/probe" && test -e "$1/disk/caseless/PROBE" && rm "$1/disk/caseless/probe"`;

const HOST = 'uname -r; id; sudo -n true; ls -d /dev/loop*; PATH=$PATH:/sbin command -v mkfs.ext4';

function caseless(t, dir) {
  const { status, stdout, stderr } = spawnSync('sh', ['-c', CASELESS, 'sh', dir], {
    encoding: 'utf8',
  });
  t.after(() => spawnSync('sh', ['-c', 'umount "$1" || sudo -n umount "$1"', 'sh', `${dir}/disk`]));
  if (!status) return join(dir, 'disk/caseless');
  const host = spawnSync('sh', ['-c', `(${HOST}) 2>&1`], { encoding: 'utf8' }).stdout;
  console.log(`no folder that ignores upper and lower case: ${stdout}${stderr}${host}`);
  return null;
}

async function filesIn(dir) {
  const found = {};
  for (const path of (await readdir(dir, { recursive: true })).sort()) {
    const file = join(dir, path);
    if ((await stat(file)).isFile()) found[path] = await readFile(file, 'utf8');
  }
  return found;
}

async function put(dir, files) {
  for (const [path, text] of Object.entries(files)) {
    await mkdir(join(dir, path, '..'), { recursive: true });
    await writeFile(join(dir, path), text);
  }
}

async function laptop(t, page) {
  const dir = await mkdtemp(join(tmpdir(), 'dream-notes-'));
  await mkdir(join(dir, 'notes'));
  const folders = { notes: join(dir, 'notes') };
  const mounted = caseless(t, dir);
  if (mounted) folders.caseless = mounted;
  let cli = null;
  await page.expose('sliccLinkSend', (message) => cli?.stdin.write(`${JSON.stringify(message)}\n`));
  t.after(() => cli?.kill());
  const link = async () => {
    cli?.kill();
    const mounts = Object.entries(folders).flatMap(([name, at]) => ['--mount', `${at}:${name}`]);
    cli = attach(CLI, ['--signal', 'stdio', '--name', 'laptop', '--no-kernel', ...mounts], {
      stdio: ['pipe', 'pipe', 'inherit'],
    });
    cli.stdin.on('error', () => {});
    createInterface({ input: cli.stdout }).on('line', (line) =>
      page.evaluate((line) => globalThis.sliccLinkReceive(line), line).catch(() => {})
    );
    await page.until(() =>
      document
        .querySelector('slicc-app')
        .model.network.status()
        .links?.devices.some((device) => device.state === 'connected')
    );
  };
  await link();
  for (const name of Object.keys(folders)) {
    const target = await page.evaluate(
      (source) => document.querySelector('slicc-app').model.network.mountFolder(source),
      `laptop/${name}`
    );
    assert.equal(target, `/mnt/laptop/${name}`);
  }
  return { folders, link };
}

async function halfWritten(path) {
  const deadline = Date.now() + 3 * 60 * 1000;
  let size = null;
  while (Date.now() < deadline) {
    size = await stat(path).then(
      (found) => found.size,
      () => null
    );
    if (size !== null && size < BIG.length) return size;
    await new Promise((resolve) => setTimeout(resolve, 2));
  }
  throw new Error(`${path} was never half written; its size is ${size}`);
}

const digest = (text) => createHash('sha256').update(text).digest('hex');

async function outcome(page, { before, after, now, note }) {
  const same = (files) => JSON.stringify(now) === JSON.stringify(files);
  if (same(after)) return 'all changes are there';
  if (same(before)) return 'the files are as before';
  const [kept] = note.match(new RegExp(`${COPIES}/[0-9a-f]+-kept-\\d+`)) ?? [];
  const lost = [];
  for (const [path, text] of Object.entries(before)) {
    const file = `${kept}/base/${path}`;
    const sum = kept ? await sh(page, `sha256sum '${file}' 2>/dev/null || echo none`) : 'none';
    if (sum.split(' ')[0] !== digest(text)) lost.push(path);
  }
  if (kept && !lost.length) return 'memory dreams names the originals';
  const sizes = Object.entries(now).map(([path, text]) => `${path} (${text.length} bytes)`);
  return `${sizes.join(', ')}; the original of ${lost.join(', ')} is nowhere; memory dreams: ${note}`;
}

const ALLOWED = [
  'all changes are there',
  'the files are as before',
  'memory dreams names the originals',
];

test('a dream over a folder that the real slicc CLI shares writes its changes back there', {
  skip: !CLI,
  timeout: 40 * 60 * 1000,
}, async (t) => {
  const page = await dreamer(t);
  const { folders, link } = await laptop(t, page);

  await t.test('a new file in a new subfolder arrives', async () => {
    const dir = join(folders.notes, 'new');
    await put(dir, { 'old.md': 'old\n' });
    const root = '/mnt/laptop/notes/new';
    const results = willDream(root, bash('mkdir -p deep/er; echo new > deep/er/new.md'));
    await dream(page, root);
    assert.equal((await ended(page, root)).state, 'done', JSON.stringify(results));
    assert.deepEqual(await filesIn(dir), { 'deep/er/new.md': 'new\n', 'old.md': 'old\n' });
  });

  for (const name of Object.keys(folders))
    for (const [what, dir, from, to] of [
      ['upper and lower case', 'case', 'Case.md', 'case.md'],
      ['how an accent is stored', 'accent', 'Caf\u00e9.md', 'Cafe\u0301.md'],
    ])
      await t.test(`a rename that changes only ${what} arrives in ${name}`, async () => {
        const at = join(folders[name], dir);
        const root = `/mnt/laptop/${name}/${dir}`;
        await put(at, { [`sub/${from}`]: 'a note\n', 'sub/other.md': 'other\n' });
        const results = willDream(root, bash(`mv 'sub/${from}' 'sub/${to}'`));
        await dream(page, root);
        assert.equal((await ended(page, root)).state, 'done', JSON.stringify(results));
        assert.deepEqual(await filesIn(at), {
          [`sub/${to}`]: 'a note\n',
          'sub/other.md': 'other\n',
        });
      });

  for (const { what, command, written, after } of [
    {
      what: 'changed',
      command: 'echo more >> big.md',
      written: 'big.md',
      after: { 'big.md': `${BIG}more\n`, 'note.md': 'changed\n' },
    },
    {
      what: 'moved',
      command: 'mv big.md moved.md',
      written: 'moved.md',
      after: { 'moved.md': BIG, 'note.md': 'changed\n' },
    },
  ])
    await t.test(
      `stopping SLICC while a ${what} note is being written back loses nothing`,
      async () => {
        const dir = join(folders.notes, what);
        const before = { 'big.md': BIG, 'note.md': 'a note\n' };
        await put(dir, before);
        const root = `/mnt/laptop/notes/${what}`;
        willDream(root, bash(`${command}; echo changed > note.md`));
        await dream(page, root);
        const size = await halfWritten(join(dir, written));
        await page.reload();
        const stopped = await filesIn(dir);
        await ready(page);
        await link();
        await agentUp(page);
        const { state, note } = await ended(page, root);
        const now = await filesIn(dir);
        const got = await outcome(page, { before, after, now, note });
        console.log(
          `stopped at ${size} bytes of ${written}, with ${stopped[written]?.length} there: ${state}, ${got}`
        );
        assert.ok(ALLOWED.includes(got), got);
      }
    );
});
