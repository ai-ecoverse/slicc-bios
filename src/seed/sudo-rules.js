import { fromGuest } from './tags.js';

const SUDOERS = '/etc/sudoers';
const SUDOERS_D = '/etc/sudoers.d';
const HOME = '/root/.slicc';
const CRON_TAGS = '/var/spool/cron/tags';
export const ASKS = `${SUDOERS_D}/zz-slicc-guests`;
export const ASIDE = `${HOME}/sudo-rules-aside.json`;
const WORD = String.raw`(?:'[^']*'|"(?:[^"\\]|\\.)*"|\\.|[^\s'"\\])+`;
const RECORDED = new RegExp(
  String.raw`^NOPASSWD\s+(\S+)\s+(?:\(([^()]*)\)\s+)?(?:Cwd\s+(${WORD})\s+)?(?:.*?\s)??Cmnd\s+(.+)$`,
  's'
);
const WRITTEN = /^(\S+)\s+[^\s=]+\s*=\s*(?:\(([^()]*)\)\s*)?(.*)$/s;
const TAG = /^([A-Z_]+)\s*:\s*/;
const CONE = /^cone(-[1-9]\d*)?$/;
export const SCOOP = /^scoop-[a-z0-9][a-z0-9._-]*$/;
const POLICY = /^\/etc\/sudoers(\.d\/[^/.][^/]*)?$/;
const DECIDES = /^\/etc(\/(sudoers|passwd|group)(\.d)?(\/.*)?)?$/;

function written(text) {
  const [, who, target, spec = ''] = WRITTEN.exec(text) ?? [];
  let command = spec;
  let asks = true;
  for (let tag = TAG.exec(command); tag; tag = TAG.exec(command)) {
    if (tag[1] === 'PASSWD' || tag[1] === 'NOPASSWD') asks = tag[1] === 'PASSWD';
    command = command.slice(tag[0].length);
  }
  return asks ? null : [who, target, undefined, command];
}

export function standing(line) {
  const text = line.trim();
  if (text.startsWith('#')) return null;
  const found = RECORDED.exec(text)?.slice(1) ?? written(text);
  if (!found) return null;
  const [who, target = 'root', folder, command] = found;
  return { who, target, folder, command: command.replace(/\s+""$/, '') };
}

export const keyOf = ({ file, line }) => `${file}\n${line}`;

export const movable = ({ who, file }) => (CONE.test(who) || SCOOP.test(who)) && file !== SUDOERS;

const tagsOf = ({ tag, tags }) => [tag, ...(tags ?? [])].filter((each) => typeof each === 'string');

function userIn(tag) {
  try {
    return JSON.parse(tag)
      .agentId?.replace(/^cone:/, '')
      .replace(/^scoop:/, 'scoop-');
  } catch {
    return undefined;
  }
}

const missing = (instead) => (error) => {
  if (['ENOENT', 'EISDIR'].includes(error.code)) return instead;
  throw error;
};

const textOf = (client, file) => client.fs.readText(file).catch(missing(''));
const statOf = (client, path) => client.fs.lstat(path).catch(missing(null));

async function filesOf(client) {
  const names = await client.fs.readdir(SUDOERS_D).catch(missing([]));
  const files = [SUDOERS, ...names.sort().map((name) => `${SUDOERS_D}/${name}`)];
  const read = [];
  for (const file of files)
    if (POLICY.test(file) && !file.endsWith('~') && !(await statOf(client, file))?.isSymbolicLink)
      read.push(file);
  return read;
}

async function problems(client, text) {
  const { stderr } = await client.run(
    ['/usr/bin/visudo', '-c', ...(text === undefined ? [] : ['-f', '-'])],
    { cwd: '/', ...(text === undefined ? {} : { stdin: text }) }
  );
  return stderr.split('\n').filter(Boolean).length;
}

async function change(client, file, text) {
  const old = await textOf(client, file);
  if (text === old) return;
  const failed = () => new Error(`SLICC couldn’t change ${file}: it wouldn’t pass visudo -c`);
  if ((await problems(client, text)) > (await problems(client, old))) throw failed();
  const before = await problems(client);
  if (text.trim() || file === SUDOERS) await client.fs.writeFile(file, text);
  else await client.fs.rm(file, { force: true });
  if ((await problems(client)) <= before) return;
  await client.fs.writeFile(file, old);
  throw failed();
}

async function readAside(client) {
  for (const path of ['/root', HOME, ASIDE]) {
    const stat = await statOf(client, path);
    if (stat && (stat.uid !== 0 || stat.isSymbolicLink || (stat.mode & 0o022) !== 0))
      throw new Error(`others than root can change ${path}`);
  }
  const text = await textOf(client, ASIDE);
  const rules = (text ? JSON.parse(text) : []).map(({ file, line, guests = [] }) => ({
    file,
    line,
    guests,
    ...standing(line),
  }));
  const wrong = ({ file, who, guests }) =>
    !POLICY.test(file) || !who || !guests.every((cone) => CONE.test(cone));
  if (rules.some(wrong)) throw new Error(`${ASIDE} isn’t as SLICC wrote it`);
  return rules;
}

async function writeAside(client, rules) {
  if (!(await client.fs.exists(HOME))) await client.fs.mkdir(HOME);
  const kept = rules.map(({ file, line, guests }) => ({ file, line, guests }));
  await client.fs.writeFile(ASIDE, JSON.stringify(kept));
}

async function setAside(client, rules) {
  const aside = await readAside(client);
  for (const file of await filesOf(client)) {
    const chosen = new Set(rules.filter((rule) => rule.file === file).map(({ line }) => line));
    const lines = (await textOf(client, file)).split('\n');
    const moves = (line) => chosen.has(line) && standing(line);
    if (!lines.some(moves)) continue;
    const have = new Set(aside.map(keyOf));
    for (const line of new Set(lines.filter(moves)))
      if (!have.has(keyOf({ file, line }))) aside.push({ file, line, guests: [] });
    await writeAside(client, aside);
    await change(client, file, lines.filter((line) => !moves(line)).join('\n'));
  }
}

async function putBack(client, rules) {
  const back = new Set(rules.map(keyOf));
  let aside = await readAside(client);
  const mine = aside.filter((rule) => back.has(keyOf(rule)));
  for (const file of new Set(mine.map((rule) => rule.file))) {
    const text = await textOf(client, file);
    const have = new Set(text.split('\n'));
    const lines = mine.filter((rule) => rule.file === file).map(({ line }) => line);
    const added = lines.filter((line) => !have.has(line)).map((line) => `${line}\n`);
    const start = text === '' || text.endsWith('\n') ? text : `${text}\n`;
    if (added.length) await change(client, file, `${start}${added.join('')}`);
    aside = aside.filter((rule) => rule.file !== file || !back.has(keyOf(rule)));
    await writeAside(client, aside);
  }
}

async function mark(client, live, cones) {
  const aside = await readAside(client);
  const applies = await Promise.all(cones.map((cone) => subjects(live, [cone])));
  const marked = aside.map((rule) => {
    const guests = cones.filter((_, i) => applies[i](rule.who));
    return { ...rule, guests: [...new Set([...rule.guests, ...guests])].sort() };
  });
  if (JSON.stringify(marked) !== JSON.stringify(aside)) await writeAside(client, marked);
}

async function ownersOf({ users, groups }) {
  const cones = new Map();
  for (const { name, gid } of await groups.list()) if (CONE.test(name)) cones.set(gid, name);
  const owners = new Map();
  for (const { name, gid, groups: more } of await users.list()) {
    const mine = [gid, ...more].map((id) => cones.get(id)).filter(Boolean);
    if (CONE.test(name)) owners.set(name, name);
    else if (SCOOP.test(name)) owners.set(name, mine.find((cone) => cone !== 'cone') ?? 'cone');
  }
  return owners;
}

async function subjects(live, cones) {
  const owners = await ownersOf(live);
  const mine = (name) => owners.has(name) && (!cones || cones.includes(owners.get(name)));
  const accounts = (await live.users.list()).filter(({ name }) => mine(name));
  const gids = new Set(accounts.flatMap(({ gid, groups }) => [gid, ...groups]));
  const groups = (await live.groups.list()).filter(({ gid }) => gids.has(gid));
  const names = new Set(['ALL', ...(cones ?? []), ...groups.map(({ name }) => `%${name}`)]);
  return (who) => names.has(who) || mine(who) || (SCOOP.test(who) && !owners.has(who));
}

async function leftBehind(client, live) {
  const names = new Map((await live.users.list()).map(({ uid, name }) => [uid, name]));
  const owners = await ownersOf(live);
  const rows = (await client.ps()).filter((row) => row.state !== 'Z' && fromGuest(row));
  const { v: _version, ...tables } = JSON.parse((await textOf(client, CRON_TAGS)) || '{}');
  const jobs = Object.entries(tables).filter(([, table]) => Object.values(table).some(fromGuest));
  const found = [
    ...rows.flatMap((row) => [names.get(row.uid), ...tagsOf(row).map(userIn)]),
    ...jobs.map(([path]) => path.split('/').at(-1)),
  ];
  const cones = found.map((name) => owners.get(name) ?? (SCOOP.test(name) ? 'cone' : name));
  return [...new Set(cones.filter((name) => CONE.test(name)))];
}

export function sudoRules({ kernel, attach }) {
  const open = async () => {
    const live = kernel();
    if (!live) throw new Error('SLICC is still starting. Try again in a moment.');
    if (live.users?.mode !== 'enforce') return {};
    return { live, client: await attach(await live.connect()) };
  };
  const using = async (task, idle) => {
    const { live, client } = await open();
    if (!client) return idle;
    try {
      return await task(client, live);
    } finally {
      await client.close();
    }
  };
  const list = (cones) =>
    using(async (client, live) => {
      const applies = await subjects(live, cones);
      const found = [];
      for (const file of await filesOf(client))
        for (const line of (await textOf(client, file)).split('\n')) {
          const rule = standing(line);
          if (rule && applies(rule.who)) found.push({ file, line, ...rule });
        }
      return found;
    }, []);
  return {
    async watch(changed) {
      const { client } = await open();
      await client?.fs.watch(['/etc', '/var'], { recursive: true }, ({ paths = [], overflow }) => {
        if (overflow || paths.some((path) => path === CRON_TAGS || DECIDES.test(path))) changed();
      });
    },
    list,
    owners: () => using((_client, live) => ownersOf(live), new Map()),
    aside: (cones) =>
      using(async (client, live) => {
        const applies = await subjects(live, cones);
        return (await readAside(client)).filter((rule) => applies(rule.who));
      }, []),
    allAside: () => using(readAside, []),
    setAside: async (rules) => rules.length && using((client) => setAside(client, rules)),
    putBack: async (rules) => rules.length && using((client) => putBack(client, rules)),
    mark: async (cones) => cones.length && using((client, live) => mark(client, live, cones)),
    left: () => using(leftBehind, []),
    ask: (cones) =>
      using(async (client, live) => {
        const owners = [...(await ownersOf(live))];
        const mine = owners.filter(([, cone]) => !cones || cones.includes(cone));
        const names = [...new Set([...(cones ?? []), ...mine.map(([name]) => name)])].sort();
        const lines = names.map((name) => `Defaults:${name} timestamp_timeout=0\n`);
        const why = '# A cone with guests always asks before sudo.\n';
        return change(client, ASKS, lines.length ? `${why}${lines.join('')}` : '');
      }),
  };
}

export const reviewed = (tools, always = []) =>
  typeof tools === 'string' && tools !== 'off' && always.length === 0;

function described({ who, target, folder, command, file }) {
  const what = command === '*' || command === 'ALL' ? 'every command' : command;
  const whose =
    who === 'ALL' ? 'every user' : who.startsWith('%') ? `the group ${who.slice(1)}` : who;
  const as = target === 'root' ? '' : `, as ${target}`;
  const from = folder ? `, from the folder ${folder}` : '';
  return `${what} (for ${whose}${as}${from}), in ${file}`;
}

const numbered = (rules) => rules.map((rule, i) => `${i + 1}. ${described(rule)}`).join('; ');
const ELSEWHERE = ' You can do that in the tab that runs SLICC.';

const activePrompt = (rule, name, title, action) => ({
  title,
  body: `${described(rule)}\nThis command then runs without asking while ${name} has guests.`,
  action,
  cancel: 'Cancel',
  variant: 'destructive',
});

export const putBackPrompt = (rule, name) =>
  activePrompt(rule, name, 'Put this rule back?', 'Put back');

export const keepPrompt = (rule, name) => activePrompt(rule, name, 'Keep this rule?', 'Keep');

export const returnPrompt = (rules) => ({
  title: rules.length === 1 ? 'Put this rule back?' : `Put ${rules.length} rules back?`,
  body: `${rules.map(described).join('\n')}\n${rules.length === 1 ? 'This command then runs' : 'These commands then run'} without asking.`,
  action: 'Put back',
  cancel: 'Cancel',
  variant: 'destructive',
});

export function sharedNotice(id, { name, rules, keepable, elsewhere = false }) {
  const choice = keepable
    ? 'Guests wait until you set aside or keep each rule.'
    : 'Guests wait until you set each rule aside. None can be kept while a guest’s tool calls aren’t all reviewed.';
  const buttons = rules.flatMap((_, i) => [
    { id: `aside:${i}`, label: `Set aside ${i + 1}` },
    ...(keepable ? [{ id: `keep:${i}`, label: `Keep ${i + 1}…` }] : []),
  ]);
  return {
    id,
    tone: 'warning',
    title: `Some sudo rules also cover ${name}`,
    body: `These commands run without asking while this cone has guests: ${numbered(rules)}. Others may need these rules. ${choice}${elsewhere ? ELSEWHERE : ''}`,
    actions: elsewhere ? [] : buttons,
    ...(elsewhere ? { session: true } : { dismissible: false }),
  };
}

export function asideNotice(id, { name, rules, keepable, open, elsewhere = false }) {
  const count = rules.length === 1 ? '1 standing rule is' : `${rules.length} standing rules are`;
  const unreviewed = keepable
    ? ''
    : ' None can go back while a guest’s tool calls aren’t all reviewed.';
  const backs = rules.map((_, i) => ({ id: `back:${i}`, label: `Put back ${i + 1}…` }));
  const where = elsewhere ? ' You can see them in the tab that runs SLICC.' : '';
  return {
    id,
    tone: 'info',
    title: `Sudo rules of ${name} are set aside`,
    body: `While this cone has guests, SLICC asks before every sudo. ${count} set aside.${open ? ` ${numbered(rules)}.${unreviewed}` : where}`,
    actions: elsewhere
      ? []
      : [
          { id: 'show', label: open ? 'Hide rules' : 'Show rules' },
          ...(open && keepable ? backs : []),
        ],
    session: true,
  };
}

export function afterNotice(id, { name, rules, open }) {
  const count = rules.length === 1 ? '1 sudo rule is' : `${rules.length} sudo rules are`;
  const backs = rules.map((_, i) => ({ id: `back:${i}`, label: `Put back ${i + 1}…` }));
  return {
    id,
    tone: 'info',
    title: `${name} has no guests any more`,
    body: `${count} still set aside.${open ? ` ${numbered(rules)}.` : ''}`,
    actions: [
      { id: 'show', label: open ? 'Hide rules' : 'Show rules' },
      ...(open ? backs : []),
      ...(rules.length > 1 ? [{ id: 'all', label: 'Put all back…' }] : []),
    ],
    session: true,
  };
}
