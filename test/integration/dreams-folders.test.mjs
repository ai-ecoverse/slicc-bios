import assert from 'node:assert/strict';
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
  const notes = await mkdtemp(join(tmpdir(), 'dream-notes-'));
  await page.evaluate(() => document.querySelector('slicc-app').model.network.setExit(null));
  let cli = null;
  await page.expose('sliccLinkSend', (message) => cli?.stdin.write(`${JSON.stringify(message)}\n`));
  t.after(() => cli?.kill());
  const link = async () => {
    cli?.kill();
    const mount = ['--mount', `${notes}:notes`];
    cli = attach(CLI, ['--signal', 'stdio', '--name', 'laptop', '--no-kernel', ...mount], {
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
  const target = await page.evaluate(() =>
    document.querySelector('slicc-app').model.network.mountFolder('laptop/notes')
  );
  assert.equal(target, '/mnt/laptop/notes');
  return { notes, link };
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

const CHANGES = [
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
];

async function restart(page, { link, root, first }) {
  const hold = first === 'folder';
  if (hold)
    await page.evaluate(() => sessionStorage.setItem('hold-agent', 'until the folder is back'));
  await page.reload();
  await ready(page, undefined, { tools: !hold });
  if (hold) await page.until(() => typeof window.startAgent === 'function');
  else await agentUp(page);
  await link();
  await page.until(
    async (note) => (await window.sh(`cat '${note}'`)).status === 0,
    `${root}/note.md`
  );
  if (!hold) return;
  const held = await page.evaluate(() => {
    window.startAgent();
    return window.heldAgents;
  });
  assert.equal(held, 1, 'SLICC started the agent again while the test held it');
  await agentUp(page);
}

const HIDDEN = /(^|\/)\./;

async function dreamsOn(page, { root, dir }) {
  const results = willDream(root, bash('find . -type f | sort'));
  await dream(page, root, ['find', 'sort']);
  const { state, note } = await ended(page, root);
  const there = Object.keys(await filesIn(dir));
  assert.equal(state, 'done', note);
  assert.deepEqual(results[0].trim().split('\n'), there.map((path) => `./${path}`).sort());
  const names = await readdir(dir, { recursive: true });
  assert.deepEqual(
    names.filter((path) => HIDDEN.test(path)),
    []
  );
}

async function stopped(page, { what, command, written, after, notes, link, first }) {
  const name = `${what}-${first}`;
  const dir = join(notes, name);
  const root = `/mnt/laptop/notes/${name}`;
  const before = { 'big.md': BIG, 'note.md': 'a note\n' };
  await put(dir, before);
  willDream(root, bash(`${command}; echo changed > note.md`));
  await dream(page, root);
  const size = await halfWritten(join(dir, written)).catch(async (error) => {
    const listed = await sh(page, 'cd /home/cone && memory dreams', 'cone');
    throw new Error(`${error.message}; memory dreams: ${listed}`);
  });
  const from = Date.now();
  await restart(page, { link, root, first });
  const up = Date.now();
  const mounts = await sh(
    page,
    'while read -r at; do case $at in *laptop*) echo "$at" ;; esac; done < /proc/mounts'
  );
  const { state, note } = await ended(page, root);
  const took = `restarted in ${up - from} ms, ended ${Date.now() - up} ms later`;
  const now = await filesIn(dir);
  const got = await outcome(page, { before, after, now, note });
  console.log(`stopped at ${size} bytes of ${written}, the ${first} back first: ${state}, ${got}`);
  console.log(`${took}; ${mounts.trim()}; memory dreams: ${note}`);
  assert.ok(ALLOWED.includes(got), got);
  await dreamsOn(page, { root, dir });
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
  const { notes, link } = await laptop(t, page);

  await t.test('a new file in a new subfolder arrives', async () => {
    const dir = join(notes, 'new');
    await put(dir, { 'old.md': 'old\n' });
    const root = '/mnt/laptop/notes/new';
    const results = willDream(root, bash('mkdir -p deep/er; echo new > deep/er/new.md'));
    await dream(page, root);
    const { state, note } = await ended(page, root);
    assert.equal(state, 'done', `${note} ${JSON.stringify(results)}`);
    assert.deepEqual(await filesIn(dir), { 'deep/er/new.md': 'new\n', 'old.md': 'old\n' });
  });

  for (const [what, dir, from, to] of [
    ['upper and lower case', 'case', 'Case.md', 'case.md'],
    ['how an accent is stored', 'accent', 'Caf\u00e9.md', 'Cafe\u0301.md'],
  ])
    await t.test(`a rename that changes only ${what} arrives`, async () => {
      const at = join(notes, dir);
      const root = `/mnt/laptop/notes/${dir}`;
      await put(at, { [`sub/${from}`]: 'a note\n', 'sub/other.md': 'other\n' });
      const results = willDream(root, bash(`mv 'sub/${from}' 'sub/${to}'`));
      await dream(page, root);
      const { state, note } = await ended(page, root);
      assert.equal(state, 'done', `${note} ${JSON.stringify(results)}`);
      assert.deepEqual(await filesIn(at), { [`sub/${to}`]: 'a note\n', 'sub/other.md': 'other\n' });
    });

  await t.test('a note that moves to a name someone else takes meanwhile stays', async () => {
    const dir = join(notes, 'taken');
    await put(dir, { 'mine.md': 'mine\n' });
    const root = '/mnt/laptop/notes/taken';
    const first = () => put(dir, { 'taken.md': 'theirs\n' });
    willDream(root, { ...bash('mv mine.md taken.md'), first });
    await dream(page, root);
    const { state, note } = await ended(page, root);
    const now = await filesIn(dir);
    assert.deepEqual(now, { 'mine.md': 'mine\n', 'taken.md': 'theirs\n' }, `${state}: ${note}`);
  });

  for (const first of ['folder', 'agent'])
    for (const change of CHANGES)
      await t.test(
        `stopping SLICC while a ${change.what} note is being written back loses nothing when the ${first} is back first`,
        () => stopped(page, { ...change, notes, link, first })
      );
});
