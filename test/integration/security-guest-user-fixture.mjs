import { readFile } from 'node:fs/promises';
import { gunzipSync } from 'node:zlib';
import { attachKernel } from '@ai-ecoverse/slicc-kernel/node';
import { unpackTar } from 'modern-tar';
import { download } from '../../node_modules/@ai-ecoverse/slicc-shared-web/harness/cdn.mjs';
import { guestsAtStart } from '../../src/seed/guest-homes.js';
import { kernelSource } from '../../src/seed/users.js';
import { bounded } from './full-storage-security-fixture.mjs';
import { rightsKernel } from './security-rights-fixture.mjs';

export const KEY = '0123456789';
export const GUEST = `guest-${KEY}`;
export const AGENT = `guest:${KEY}`;
export const READS = `${AGENT}:reads`;
export const OTHER = 'guest-9876543210';
export const SPEC = { name: GUEST, homeMode: 0o700, umask: 0o077 };
export const WORK = { user: GUEST, agentId: AGENT, sudo: false };
export const READING = {
  user: 'cone',
  agentId: READS,
  readonly: true,
  spawn: false,
  sudo: false,
};
export const SEATS = '/var/lib/slicc/agent/guests';
export const SEAT = `${SEATS}/${KEY}.json`;
export const KINDS = ['open.url', 'capture.screen'];
export const NO_LISTS = ['connect-folders'];
export const CHECKED = 'connect-folders-checked';
export const RENAMES = 'connect-folders-renames';

const PROGRAMS = {
  files: `export default async function (ctx) {
  for (const [method, ...args] of JSON.parse(ctx.argv[1])) await ctx.fs[method](...args);
  return 0;
}
`,
  change: `export default async function (ctx) {
  const [, at, other] = ctx.argv;
  await ctx.write(1, 'started');
  for (;;) {
    await ctx.fs.rename(at, at + '.own');
    await ctx.fs.symlink(other, at);
    await ctx.fs.unlink(at);
    await ctx.fs.rename(at + '.own', at);
  }
}
`,
  chmods: `export default async function (ctx) {
  await ctx.write(1, 'started');
  for (;;) for (const mode of [0o711, 0o700]) await ctx.fs.chmod(ctx.argv[1], mode);
}
`,
  leave: `export default async function (ctx) {
  await ctx.spawn({ argv: ['stay'], env: ctx.env });
  return 0;
}
`,
  memory: `export default async function (ctx) {
  const at = '/' + ctx.env.USER + '-' + ctx.pid;
  const tries = {
    write: () => ctx.fs.writeFile('/dev/shm' + at, 'x'),
    read: async () => {
      if (await ctx.fs.exists('/dev/shm' + at)) await ctx.fs.readFile('/dev/shm' + at);
      else await ctx.fs.readFile('/dev/shm/shared');
    },
    list: () => ctx.fs.readdir('/dev/shm'),
    reopen: async () => {
      const { mode } = await ctx.fs.stat('/dev/shm');
      await ctx.fs.chmod('/dev/shm', mode & 0o7777);
    },
    tmp: () => ctx.fs.writeFile('/tmp' + at, 'x'),
  };
  const out = {};
  for (const [name, attempt] of Object.entries(tries))
    out[name] = await attempt().then(() => 'ok', (error) => error.code ?? String(error));
  await ctx.write(1, JSON.stringify(out));
  return 0;
}
`,
  rights: `export default async function (ctx) {
  const tries = {
    list: (at) => ctx.fs.readdir(at),
    read: (at) => ctx.fs.readFile(at + '/note'),
    write: async (at) => {
      const made = at + '/by-' + ctx.env.USER;
      await ctx.fs.writeFile(made, 'x');
      await ctx.fs.unlink(made);
    },
  };
  const out = {};
  for (const at of ctx.argv.slice(1)) {
    const said = [];
    for (const attempt of Object.values(tries))
      said.push(await attempt(at).then(() => 'ok', (error) => error.code ?? String(error)));
    out[at] = said.join(' ');
  }
  await ctx.write(1, JSON.stringify(out));
  return 0;
}
`,
  keeps: `export default async function (ctx) {
  const [, path, stop] = ctx.argv;
  let last = null;
  for (let tries = 1; !(await ctx.fs.exists(stop)); tries += 1) {
    const said = await ctx.fs.readFile(path).then(() => 'read', (error) => error.code);
    if (said !== last) await ctx.write(1, JSON.stringify({ said, tries, at: Date.now() }) + '\\n');
    last = said;
    await new Promise((next) => setTimeout(next));
  }
  return 0;
}
`,
  seeks: `export default async function (ctx) {
  const [, last, ...paths] = ctx.argv;
  const read = (at) =>
    ctx.fs.readFile(at).catch((error) => {
      if (error.code !== 'EISDIR') throw error;
      return ctx.fs.readdir(at);
    });
  const tries = [(at) => ctx.fs.lstat(at), read];
  const said = Object.fromEntries(paths.map((at) => [at, []]));
  let rounds = 0;
  for (let done = false; !done; rounds += 1) {
    done = await ctx.fs.exists(last);
    for (const at of paths) {
      const codes = [];
      for (const attempt of tries)
        codes.push(await attempt(at).then(() => 'ok', (error) => error.code ?? String(error)));
      if (!said[at].includes(codes.join(' '))) said[at].push(codes.join(' '));
    }
    if (rounds === 0) await ctx.write(2, 'started');
    await new Promise((next) => setTimeout(next));
  }
  await ctx.write(1, JSON.stringify({ rounds, said }));
  return 0;
}
`,
  variable: `export default async function (ctx) {
  await ctx.write(1, ctx.env[ctx.argv[1]] ?? 'unset');
  return 0;
}
`,
  stay: `export default async function (ctx) {
  const home = ctx.env.HOME;
  await ctx.fs.writeFile(home + '/waiting', 'yes');
  while (!(await ctx.fs.exists(home + '/go'))) await new Promise((next) => setTimeout(next, 5));
  const said = {
    sudo: (await ctx.sudo(['who'])).error ?? 'sudo ran',
    http: await ctx.fetch('https://example.test/').then((r) => r.text(), (error) => error.message),
  };
  await ctx.fs.writeFile(home + '/said.new', JSON.stringify(said));
  await ctx.fs.rename(home + '/said.new', home + '/said');
  return 0;
}
`,
};

const lock = new URL('../../src/packages/package-lock.json', import.meta.url);
const locked = JSON.parse(await readFile(lock, 'utf8')).packages;
const unpacked = new Map();

async function filesOf(at) {
  const files = await unpackTar(gunzipSync(await download(locked[at].resolved)));
  return files.filter(({ header }) => header.type === 'file');
}

function only(names, data) {
  const manifest = JSON.parse(Buffer.from(data));
  const commands = Object.fromEntries(names.map((name) => [name, manifest.slicc.commands[name]]));
  return JSON.stringify({ ...manifest, slicc: { ...manifest.slicc, commands } });
}

export async function addPackage(kernel, name, commands) {
  const at = `node_modules/@ai-ecoverse/${name}`;
  if (!unpacked.has(at)) unpacked.set(at, filesOf(at));
  for (const { header, data } of await unpacked.get(at)) {
    const path = header.name.replace(/^package/, at);
    const filtered = commands && path === `${at}/package.json`;
    await kernel.writeFile(`/${path}`, filtered ? only(commands, data) : data);
  }
}

export async function addPrograms(kernel) {
  await kernel.writeFile(
    '/node_modules/guest-probe/package.json',
    JSON.stringify({
      slicc: {
        commands: Object.fromEntries(
          Object.keys(PROGRAMS).map((name) => [name, { abi: 'js', module: `${name}.mjs` }])
        ),
      },
    })
  );
  for (const [name, source] of Object.entries(PROGRAMS))
    await kernel.writeFile(`/node_modules/guest-probe/${name}.mjs`, source);
  await addPackage(kernel, 'wasm-coreutils', ['chgrp', 'chmod', 'chown']);
}

export async function guestKernel(
  t,
  { users = 'enforce', without = [], adds = [], storage, prepare = async () => {} } = {}
) {
  const made = await rightsKernel(t, KINDS, users);
  const { kernel, requests } = made;
  const { supports } = kernel;
  kernel.supports = (name) => adds.includes(name) || (!without.includes(name) && supports(name));
  await addPrograms(kernel);
  await prepare(kernel);
  await (await guestsAtStart(kernel, attachKernel, storage)).moved;
  const source = kernelSource(kernel, requests, attachKernel, storage);
  const root = await attachKernel(await kernel.connect());
  const run = (client, argv, options) =>
    bounded(client.run(argv, { cwd: '/', ...options }), argv.join(' '), 30_000);
  const files = async (...calls) => {
    const { status, stderr } = await run(root, ['files', JSON.stringify(calls)]);
    if (status) throw new Error(stderr);
  };
  const seat = async (fields = {}, path = SEAT) => {
    await kernel.writeFile(
      path,
      JSON.stringify({ v: 1, cone: 'cone', expiresAt: null, ...fields })
    );
    await kernel.chmod(SEATS, 0o700);
    await kernel.chmod(path, 0o600);
  };
  const client = async (options) => attachKernel(await source.connect(options));
  return { ...made, source, client, rootClient: root, run, files, seat };
}

export async function groupsOf(kernel, user) {
  return (await kernel.groups.list())
    .filter(({ members }) => members.includes(user))
    .map(({ name }) => name)
    .sort();
}
