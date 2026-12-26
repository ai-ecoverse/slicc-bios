import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, statSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { arch, platform, tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { agentUp, ready } from './bios.mjs';
import { attach, CLI } from './cli.mjs';
import { bash, dream, ended, sh, willDream } from './dreams-fixture.mjs';

export { CLI };
export const ROOT = '/mnt/laptop/notes';
const HIDDEN = '.slicc-dream-in-progress-';
const MINUTE = 60_000;

const program = () =>
  createRequire(import.meta.url).resolve(
    `@ai-ecoverse/slicc-${platform()}-${arch() === 'x64' ? 'amd64' : arch()}/bin/slicc`
  );

export const isHidden = (path) => path.split('/').some((part) => part.startsWith('.'));

export async function filesIn(dir) {
  const found = {};
  for (const path of (await readdir(dir, { recursive: true })).sort()) {
    const file = join(dir, path);
    if ((await stat(file)).isFile()) found[path] = await readFile(file, 'utf8');
  }
  return found;
}

export const notesIn = async (dir) =>
  Object.fromEntries(Object.entries(await filesIn(dir)).filter(([path]) => !isHidden(path)));

export async function put(dir, files) {
  for (const [path, text] of Object.entries(files)) {
    await mkdir(join(dir, path, '..'), { recursive: true });
    await writeFile(join(dir, path), text);
  }
}

const own = (dir) => readdirSync(dir).find((name) => name.startsWith(HIDDEN)) ?? null;

export function progress(dir) {
  const hidden = existsSync(dir) ? own(dir) : null;
  const size = (path) => statSync(join(dir, path), { throwIfNoEntry: false })?.size ?? null;
  return {
    hidden,
    size,
    fresh: (path) => (hidden ? size(join(hidden, 'new', path)) : null),
    aside: (path) => (hidden ? size(join(hidden, 'old', path)) : null),
  };
}

export async function seen(dir, what, look, ms = 5 * MINUTE) {
  for (const end = Date.now() + ms; ; ) {
    const now = progress(dir);
    if (look(now)) return now;
    if (Date.now() > end) throw new Error(`${dir}: never saw that ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 2));
  }
}

export async function laptop(t, page) {
  const notes = await mkdtemp(join(tmpdir(), 'dream-notes-'));
  await page.evaluate(() => document.querySelector('slicc-app').model.network.setExit(null));
  let cli = null;
  const drop = () => cli?.kill('SIGKILL');
  await page.expose('sliccLinkSend', (message) => cli?.stdin.write(`${JSON.stringify(message)}\n`));
  t.after(drop);
  const link = async () => {
    drop();
    const args = ['--signal', 'stdio', '--name', 'laptop', '--no-kernel'];
    cli = attach(program(), [...args, '--mount', `${notes}:notes`], {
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
  assert.equal(target, ROOT);
  return { notes, link, drop, freeze: () => cli.kill('SIGSTOP') };
}

const readable = (page, path) =>
  page.within(
    2 * MINUTE,
    async (path) => (await window.sh(`[ -r '${path}' ] && ls '${path}'`)).status === 0,
    path
  );

export async function restart(page, { link, root, first }) {
  const hold = first === 'folder';
  if (hold)
    await page.evaluate(() => sessionStorage.setItem('hold-agent', 'until the folder is back'));
  await page.reload();
  await ready(page, undefined, { tools: !hold });
  if (hold) await page.until(() => typeof window.startAgent === 'function');
  else {
    await agentUp(page);
    await ended(page, root);
  }
  await link();
  await readable(page, root);
  if (!hold) return;
  const held = await page.evaluate(() => {
    window.startAgent();
    return window.heldAgents;
  });
  assert.equal(held, 1, 'SLICC started the agent again while the test held it');
  await agentUp(page);
}

const digest = (text) => createHash('sha256').update(text).digest('hex');

async function savedIn(page, root) {
  const listing = await sh(page, 'cd /home/cone && memory dreams', 'cone');
  const folders = listing.split('\n').flatMap((line) => {
    const [state, base, , dir] = line.split('\t');
    return state === 'saved' && base === `kb ${root}` ? [dir] : [];
  });
  const lists = await Promise.all(folders.map((dir) => sh(page, `cat '${dir}/list'`)));
  return new Set(
    lists.flatMap((list) =>
      list
        .split('\n')
        .filter(Boolean)
        .map((line) => {
          const [, hash, path] = /^\S+ ([0-9a-f]{64}) {2}(.+)$/.exec(line);
          return `${hash} ${path}`;
        })
    )
  );
}

const BESIDE = / \(before the dream\)(?=\.md$)/;

export async function judged(page, { root, dir, before, after, finished }) {
  const now = await notesIn(dir);
  const saved = finished ? await savedIn(page, root) : new Set();
  const texts = Object.values(now);
  const lost = Object.entries(before)
    .filter(([path, text]) => {
      const there = texts.some((found) => found.startsWith(text));
      return !there && !saved.has(`${digest(text)} ${path}`);
    })
    .map(([path]) => path);
  const torn = Object.entries(now)
    .filter(([path, text]) => ![before[path.replace(BESIDE, '')], after[path]].includes(text))
    .map(([path, text]) => `${path} (${text.length} bytes)`);
  assert.deepEqual({ lost, torn }, { lost: [], torn: [] });
  const same = (files) => JSON.stringify(now) === JSON.stringify(files);
  if (same(after)) return 'all changes are there';
  return same(before) ? 'the notes are as before' : 'some changes are there';
}

export async function tidied(page, { root, dir }, ms = 6 * MINUTE) {
  const from = Date.now();
  await seen(dir, 'the hidden folder was gone', ({ hidden }) => !hidden, ms);
  await page.within(
    ms,
    async (root) => {
      const { stdout } = await window.sh('cd /home/cone && memory dreams', 'cone');
      const lines = stdout.split('\n').filter((line) => line.includes(`\tkb ${root}\t`));
      return !lines.some((line) => line.includes('not every old file is back'));
    },
    root
  );
  return Math.round((Date.now() - from) / 1000);
}

export async function listed(page, { root, dir }) {
  const results = willDream(root, bash('find . -type f | sort'));
  await dream(page, root, ['find', 'sort']);
  const { state, note } = await ended(page, root);
  assert.equal(state, 'done', note);
  const there = Object.keys(await notesIn(dir));
  assert.deepEqual(results[0].trim().split('\n'), there.map((path) => `./${path}`).sort());
  assert.equal(progress(dir).hidden, null);
}
