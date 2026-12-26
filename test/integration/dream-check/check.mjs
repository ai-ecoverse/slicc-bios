import { mkdir, mkdtemp, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import {
  agentUp,
  connectAccount,
  connected,
  listsAccount,
  toolsSettled,
  vaultReady,
} from '../bios.mjs';
import { attach, CLI } from '../cli.mjs';
import { buildOf, LIVE, servedCommit } from './address.mjs';
import { MODEL } from './meter.mjs';
import {
  compared,
  hash,
  isHidden,
  misplaced,
  notes,
  placed,
  restoring,
  SAID,
  savedFolders,
} from './notes.mjs';

const MINUTE = 60_000;
const BEDROCK = 'amazon-bedrock';
const DAYS = 500;
const HOME = { name: 'home', root: '/home/cone/notes', theme: 'garden' };
const LAPTOP = { name: 'laptop', root: '/mnt/laptop/notes', theme: 'harbour' };
const TOLD = [
  'I only tell you a few things, so answer with one word and use no tool.',
  ...SAID.map(({ text }) => text),
].join(' ');
const LIST = [
  'shopt -s globstar nullglob dotglob',
  'for file in **; do',
  '  [ -f "$file" ] && [ ! -L "$file" ] || continue',
  `  text=; IFS= read -r -d '' text < "$file"; printf '%s\\0%s\\0' "$file" "$text"`,
  'done',
  'exit 0',
].join('\n');

function helpers() {
  globalThis.sliccKernelDebug = true;
  globalThis.checkShell = async (command, user) => {
    const client = await globalThis.sliccKernelClient();
    try {
      const tag = JSON.stringify({ kind: 'user', where: 'terminal:1' });
      const options = { cwd: '/', tag, ...(user ? { user } : {}) };
      const { status, stdout, stderr } = await client.run(['bash', '-c', command], options);
      return { status, stdout, stderr };
    } finally {
      await client.close();
    }
  };
}

async function sh(page, command, user = null) {
  const ran = await page.evaluate((...asked) => globalThis.checkShell(...asked), command, user);
  if (ran.status) throw new Error(`${command.split('\n')[0]}: ${ran.stderr.trim() || ran.status}`);
  return ran.stdout;
}

const listed = (told) =>
  Object.fromEntries(
    [...told.matchAll(/([^\0]+)\0([^\0]*)\0/g)].map(([, path, text]) => [path, text])
  );

async function onDisk(dir) {
  const found = {};
  for (const path of (await readdir(dir, { recursive: true })).sort())
    if ((await stat(join(dir, path))).isFile())
      found[path] = await readFile(join(dir, path), 'utf8');
  return found;
}

const NAMES = `shopt -s globstar nullglob dotglob; for path in **; do echo "$path"; done`;

const inPage = async (page, dir) => listed(await sh(page, `cd -- '${dir}' && {\n${LIST}\n}`));

async function up(page, { address, commit, say }) {
  await page.within(
    10 * MINUTE,
    () =>
      location.pathname.endsWith('/os/') &&
      typeof globalThis.sliccKernelClient === 'function' &&
      typeof globalThis.checkShell === 'function'
  );
  await agentUp(page, { log: say });
  await toolsSettled(page);
  await vaultReady(page, { log: say });
  const found = {
    [address]: await servedCommit(address),
    'the page': buildOf(await sh(page, 'cat /opt/slicc/os-release')),
  };
  for (const [what, is] of Object.entries(found))
    if (is !== commit) throw new Error(`${what} is at ${is}, not at ${commit}`);
}

async function laptop(page, files) {
  if (!CLI) throw new Error('there is no slicc CLI');
  const dir = await mkdtemp(join(tmpdir(), 'notes-'));
  for (const [path, text] of Object.entries(files)) {
    await mkdir(dirname(join(dir, path)), { recursive: true });
    await writeFile(join(dir, path), text);
  }
  await page.evaluate(() => document.querySelector('slicc-app').model.network.setExit(null));
  let cli = null;
  await page.expose('sliccLinkSend', (message) => cli?.stdin.write(`${JSON.stringify(message)}\n`));
  const link = async () => {
    cli?.kill();
    const mount = ['--mount', `${dir}:notes`];
    cli = attach(CLI, ['--signal', 'stdio', '--name', 'laptop', '--no-kernel', ...mount], {
      stdio: ['pipe', 'pipe', 'ignore'],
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
  if (target !== LAPTOP.root) throw new Error(`the folder is at ${target}, not at ${LAPTOP.root}`);
  const names = () => readdir(dir, { recursive: true });
  return { link, names, files: () => onDisk(dir), end: () => cli?.kill() };
}

async function home(page, files) {
  const quoted = (text) => `'${text.replaceAll("'", `'\\''`)}'`;
  const all = Object.entries(files).map(([path, text]) => [`${HOME.root}/${path}`, text]);
  const dirs = [...new Set(all.map(([file]) => quoted(dirname(file))))];
  await sh(page, `mkdir -p ${dirs.join(' ')}`, 'cone');
  for (let at = 0; at < all.length; at += 90) {
    const some = all.slice(at, at + 90);
    const lines = some.map(([file, text]) => `printf '%s' ${quoted(text)} > ${quoted(file)}`);
    await sh(page, `set -e\n${lines.join('\n')}`, 'cone');
  }
  const names = async () => (await sh(page, `cd ${HOME.root} && ${NAMES}`)).split('\n');
  return { names, files: () => inPage(page, HOME.root) };
}

async function reaches(seen, calls, more = async () => true) {
  for (const end = Date.now() + 10 * MINUTE; seen.calls < calls; ) {
    if (Date.now() > end) throw new Error(`the model was asked ${seen.calls} times, not ${calls}`);
    if (!(await more())) return;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
}

async function talk(page, seen) {
  await page.evaluate((text) => {
    const { agent } = document.querySelector('slicc-app').model;
    void agent.send(agent.active(), text);
  }, TOLD);
  await reaches(seen, 1);
  await page.within(5 * MINUTE, () => {
    const { agent } = document.querySelector('slicc-app').model;
    return !agent.busy(agent.active()) && agent.messages(agent.active()).length > 1;
  });
}

const listing = (page) => sh(page, 'cd /home/cone && memory dreams', 'cone');

async function ask(page, roots) {
  const settings = {
    memory: { extract: false },
    compaction: { idleMinutes: 0 },
    dream: { idleMinutes: 0, memory: false, model: `${BEDROCK}/${MODEL}`, bundles: roots },
  };
  await sh(
    page,
    `mkdir -p /etc/slicc/agent && printf '%s' '${JSON.stringify(settings)}' > /etc/slicc/agent/settings.json`
  );
  const queued = await sh(page, 'cd /home/cone && memory dream', 'cone');
  for (const root of roots)
    if (!queued.includes(`a knowledge-base dream into ${root} `))
      throw new Error(`no dream into ${root}: ${queued.trim()}`);
}

async function ended(page, root) {
  const line = await page.within(
    20 * MINUTE,
    async (root) => {
      const { stdout } = await globalThis.checkShell('cd /home/cone && memory dreams', 'cone');
      const lines = stdout.split('\n').filter((line) => line.includes(`\tkb ${root}\t`));
      const last = lines.find((line) => !/^(queued|running|saved)\t/.test(line));
      return !lines.some((line) => /^(queued|running)\t/.test(line)) && last;
    },
    root
  );
  const [state, , , , note = ''] = line.split('\t');
  return { state, note };
}

async function tidied(base) {
  const from = Date.now();
  for (;;) {
    const hidden = (await base.names()).filter(isHidden);
    const seconds = Math.round((Date.now() - from) / 1000);
    if (!hidden.length || seconds > 6 * 60) return { hidden, seconds };
    await new Promise((resolve) => setTimeout(resolve, 5000));
  }
}

function judged(root, { state, note, excused }, found) {
  const { changed, unsaved, lost, hidden } = found;
  return [
    ...(state === 'done' || excused ? [] : [`the dream over ${root} is ${state}: ${note}`]),
    ...(unsaved.length
      ? [`${root}: ${unsaved.length} of ${changed.length} old notes aren't saved`]
      : []),
    ...(lost.length ? [`${root}: ${lost.length} lines are lost`] : []),
    ...(hidden.length ? [`${root}: hidden files are left: ${hidden.join(', ')}`] : []),
  ];
}

const hashed = (files) =>
  Object.fromEntries(
    Object.entries(files).map(([path, text]) => [path, { sha256: hash(text), text }])
  );

export async function check({
  page,
  meter,
  address,
  commit,
  kind,
  key,
  reloadAfter = 3,
  say,
  report,
}) {
  const { problems, dreams, facts, files } = report;
  const origin = new URL(address).origin;
  const known = { address, commit, say };
  const states = {};
  const bases = [];
  const keep = async (base, at) => {
    const now = await base.files();
    states[base.root] = now;
    files[`${base.name}.json`] = [
      ...(files[`${base.name}.json`] ?? []),
      { at, notes: hashed(now) },
    ];
    return now;
  };
  const settle = async (base, from, interrupted = false) => {
    const before = states[base.root];
    const old = new Set(base.saved);
    const last = await ended(page, base.root);
    const seconds = Math.round((Date.now() - from) / 1000);
    last.excused = interrupted && ['failed', 'skipped', 'unanswered'].includes(last.state);
    const { hidden, seconds: tidy } = await tidied(base);
    if (tidy) say(`${base.root}: hidden files were there for ${tidy} s after the dream`);
    const text = await listing(page);
    files['memory-dreams.txt'] = [...(files['memory-dreams.txt'] ?? []), text];
    base.saved = savedFolders(text, base.root);
    const folders = {};
    for (const dir of base.saved.filter((dir) => !old.has(dir)))
      folders[dir] = await inPage(page, `${dir}/files`);
    const saved = Object.assign({}, ...Object.values(folders).reverse());
    const after = await keep(base, `after dream ${dreams.length + 1}`);
    const found = { ...compared({ before, after, saved }), hidden };
    problems.push(...judged(base.root, last, found));
    const path = found.changed.find((path) => path in after) ?? found.changed[0];
    const dir = Object.keys(folders).find((dir) => folders[dir][path] === before[path]);
    if (dir && path) base.restore = { listing: text, dir, path, text: before[path] };
    const { changed, added, lost, onlySaved } = found;
    const counts = { changed: changed.length, added: added.length, lost: lost.length, onlySaved };
    dreams.push({ root: base.root, ...last, seconds, tidy, ...counts });
    say(`${base.root}: ${last.state} after ${seconds} s, ${JSON.stringify(counts)}`);
    return last;
  };
  const place = (base) => {
    const { state } = dreams.findLast(({ root }) => root === base.root);
    if (state !== 'done') return;
    const found = placed({ before: base.first, after: states[base.root] });
    problems.push(...misplaced(base.root, base.theme, found));
    for (const { text, paths } of found) facts.push({ root: base.root, text, paths });
  };
  const restore = async (base) => {
    const { listing: text, dir, path, text: old } = base.restore ?? {};
    const command = dir && restoring(text, { dir, root: base.root, path });
    if (!command)
      return problems.push(`memory dreams doesn't say how to get a note of ${base.root} back`);
    await sh(page, `mkdir -p "$(dirname '${base.root}/${path}')" && ${command}`);
    const now = (await keep(base, `after getting ${path} back`))[path];
    if (now !== old) problems.push(`${path} came back as another text`);
    say(`${command}: ${now === old ? 'the old text is back' : 'another text'}`);
  };

  await page.init(helpers);
  if (LIVE.includes(address))
    await page.init(
      `() => { if (location.origin === ${JSON.stringify(origin)}) localStorage.setItem('slicc-os.dreams', 'check'); }`
    );
  await page.goto(address);
  await up(page, known);
  const days = kind === 'long' ? DAYS : 0;
  bases.push({ ...HOME, saved: [], ...(await home(page, notes(HOME.theme, days))) });
  if (kind === 'long')
    bases.push({ ...LAPTOP, saved: [], ...(await laptop(page, notes(LAPTOP.theme))) });
  try {
    for (const base of bases) base.first = await keep(base, 'before');
    await listsAccount(page, BEDROCK);
    await up(page, known);
    await connectAccount(page, BEDROCK, key);
    await connected(page, BEDROCK);
    await talk(page, meter.seen);
    say(`the cone answered, ${meter.seen.calls} model calls so far`);
    const from = Date.now();
    await ask(
      page,
      bases.map(({ root }) => root)
    );
    if (kind === 'long') {
      const more = async () => /^(queued|running)\t/m.test(await listing(page));
      await reaches(meter.seen, meter.seen.calls + reloadAfter, more);
      if (!new RegExp(`^running\\t.*\\tkb ${HOME.root}\\t`, 'm').test(await listing(page)))
        problems.push('the first dream ended before the reload');
      say(`reloading after ${meter.seen.calls} model calls`);
      await page.reload();
      await up(page, known);
      await bases[1].link();
    }
    const [own, shared] = bases;
    const again = async (base) => {
      const at = Date.now();
      await ask(page, [base.root]);
      await settle(base, at);
    };
    const { excused: cut, state: end } = await settle(own, from, Boolean(shared));
    if (cut) say(`${own.root}: ${end}, the reload interrupted it`);
    if (shared) {
      const { excused, state, note } = await settle(shared, from, true);
      if (excused) {
        say(`${shared.root}: ${state} while the folder was away, so once more: ${note}`);
        await again(shared);
      }
      await again(own);
    }
    for (const base of bases) place(base);
    for (const base of bases) await restore(base);
  } finally {
    for (const base of bases) base.end?.();
  }
}
