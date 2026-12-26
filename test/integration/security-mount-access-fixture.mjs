import { attachKernel, createNodeKernel, serveHostfsPort } from '@ai-ecoverse/slicc-kernel/node';
import { closeAtStart } from '../../src/seed/guest-folders.js';
import { createFolders, mountOpts } from '../../src/seed/mounts.js';
import { agentTag } from '../../src/seed/tags.js';
import { deviceGroups, joinCone, kernelSource } from '../../src/seed/users.js';
import { memoryStorage } from './crest-folders-fixture.mjs';
import { memoryFolder } from './fake-crest.mjs';
import { bounded } from './full-storage-security-fixture.mjs';
import { addPackage } from './security-guest-user-fixture.mjs';

const KEY = '0123456789';
export const GUEST = `guest-${KEY}`;
const SEATS = '/var/lib/slicc/agent/guests';
export const SPEC = { name: GUEST, homeMode: 0o700, umask: 0o077 };
export const WORK = { user: GUEST, agentId: `guest:${KEY}`, sudo: false };
export const USERS = 100;

const PROGRAMS = {
  files: `export default async function (ctx) {
  for (const [method, ...args] of JSON.parse(ctx.argv[1])) await ctx.fs[method](...args);
  return 0;
}
`,
  here: `export default async function (ctx) {
  await ctx.write(1, await ctx.fs.readFile('a.txt'));
  return 0;
}
`,
  look: `export default async function (ctx) {
  const decoder = new TextDecoder();
  const [, folder] = ctx.argv;
  const tries = {
    read: async () => decoder.decode(await ctx.fs.readFile(folder + '/a.txt')),
    list: async () => (await ctx.fs.readdir(folder)).join(),
    cd: async () => {
      const child = await ctx.spawn({ argv: ['here'], cwd: folder, env: ctx.env });
      return String((await ctx.wait(child.pid)).status);
    },
    write: async () => {
      await ctx.fs.writeFile(folder + '/' + ctx.env.USER + '.txt', 'x');
      return 'written';
    },
    change: async () => {
      await ctx.fs.writeFile(folder + '/a.txt', 'linked');
      return 'written';
    },
  };
  const out = {};
  for (const [name, attempt] of Object.entries(tries))
    out[name] = await attempt().catch((error) => error.code ?? String(error));
  await ctx.write(2, JSON.stringify(out));
  return 0;
}
`,
};

export async function computer(
  t,
  { storage = memoryStorage(), modes, noOther = false, lists = false } = {}
) {
  const shares = new Map();
  const refused = [];
  const said = [];
  const linked = {
    claims: (source) => source.startsWith('laptop/'),
    async fsGrant(source, { readonly }) {
      if (!shares.has(source))
        shares.set(source, memoryFolder({ 'a.txt': 'linked', 'deep/a.txt': 'deep' }, modes));
      const transport = shares.get(source).transport(readonly);
      const { port1, port2 } = new MessageChannel();
      serveHostfsPort(port1, transport);
      return { port: port2, capabilities: transport.capabilities };
    },
  };
  const ids = { uid: 0, gid: 0 };
  const folders = createFolders({
    storage,
    linked,
    scope: new EventTarget(),
    owner: () => ids,
    refused(target, line) {
      refused.push(target);
      said.push(line);
    },
    pick: async () => ({ name: 'picked' }),
    mark() {},
    attach: attachKernel,
    timers: { setTimeout: () => 0, clearTimeout() {} },
    document: null,
    protects: () => false,
  });
  const real = await createNodeKernel({ users: 'enforce', ...folders.options });
  t.after(() => real.terminate());
  const shown = { 'mount-noother': noOther, 'connect-folders': lists };
  const kernel = {
    ...real,
    insert: async () => {},
    supports: (name) => shown[name] !== false && real.supports(name),
  };
  for (const name of ['cone', 'cone-2', 'scoop-a', 'ada']) await kernel.users.add({ name });
  await deviceGroups(kernel);
  await joinCone(kernel);
  await addPackage(kernel, 'wasm-coreutils', ['chgrp', 'chmod']);
  await closeAtStart(kernel, attachKernel);
  const commands = Object.fromEntries(
    Object.keys(PROGRAMS).map((name) => [name, { abi: 'js', module: `${name}.mjs` }])
  );
  await kernel.writeFile(
    '/node_modules/probe/package.json',
    JSON.stringify({ slicc: { commands } })
  );
  for (const [name, source] of Object.entries(PROGRAMS))
    await kernel.writeFile(`/node_modules/probe/${name}.mjs`, source);
  const run = (argv, options) =>
    bounded(kernel.run(argv, { cwd: '/', ...options }), argv.join(' '), 30_000);
  const files = async (...calls) => {
    const { status, stderr } = await run(['files', JSON.stringify(calls)]);
    if (status) throw new Error(stderr);
  };
  const { uid, gid } = (await kernel.users.list()).find(({ name }) => name === 'cone');
  Object.assign(ids, { uid, gid });
  await files(['mkdir', '/mnt', {}], ['chown', '/mnt', 0, gid], ['chmod', '/mnt', 0o750]);
  for (const path of [
    '/mnt/laptop',
    '/mnt/laptop/docs',
    '/mnt/picked',
    '/usr/srv',
    '/usr/srv/docs',
  ])
    await files(['mkdir', path, { mode: 0o755 }], ['chmod', path, 0o755]);
  const model = { files: { on() {}, list: async () => [], changes: () => [] } };
  const { files: panel } = await folders.attach(kernel, model);
  const seat = `${SEATS}/${KEY}.json`;
  await kernel.writeFile(seat, JSON.stringify({ v: 1, cone: 'cone', expiresAt: null }));
  await kernel.chmod(SEATS, 0o700);
  await kernel.chmod(seat, 0o600);
  const source = kernelSource(kernel, undefined, attachKernel);
  const guest = async () => attachKernel(await source.connect(WORK));
  const look = async (as, folder) => {
    const { status, stderr } = await bounded(as(['look', folder]), `look ${folder}`, 30_000);
    if (status) throw new Error(stderr);
    return JSON.parse(stderr.slice(stderr.lastIndexOf('{')));
  };
  const user = (name) => (argv) =>
    kernel.run(argv, {
      cwd: '/',
      user: name,
      ...(name === 'ada'
        ? {}
        : { tag: agentTag(name.replace(/^(?=cone)/, 'cone:').replace('scoop-', 'scoop:')) }),
    });
  const through = (client) => (argv) => client.run(argv, { cwd: '/' });
  const share = (target, name = 'docs') =>
    kernel.mount({
      type: 'hostfs',
      source: `laptop/${name}`,
      target,
      options: mountOpts('hostfs', {}, ids, noOther),
    });
  return {
    real,
    kernel,
    folders,
    panel,
    storage,
    source,
    ids,
    refused,
    said,
    run,
    files,
    look,
    user,
    guest,
    through,
    share,
  };
}
