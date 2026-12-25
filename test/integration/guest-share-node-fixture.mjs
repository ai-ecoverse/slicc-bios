import { readFile } from 'node:fs/promises';
import { gunzipSync } from 'node:zlib';
import { attachKernel, createNodeKernel, serveHostfsPort } from '@ai-ecoverse/slicc-kernel/node';
import { unpackTar } from 'modern-tar';
import { connectAgent } from '../../node_modules/@ai-ecoverse/slicc-agent/dist/client.js';
import { accountOf } from '../../node_modules/@ai-ecoverse/slicc-agent/dist/guests/account.js';
import { serveAdmin } from '../../node_modules/@ai-ecoverse/slicc-agent/dist/kernel/users.js';
import { start } from '../../node_modules/@ai-ecoverse/slicc-agent/dist/main.js';
import { Vault } from '../../node_modules/@ai-ecoverse/slicc-agent/dist/secrets/vault.js';
import { createAgentModel } from '../../node_modules/@ai-ecoverse/slicc-agent/dist/spectrum/index.js';
import { openMemorySqliteStorage } from '../../node_modules/@ai-ecoverse/slicc-agent/dist/sqlite.js';
import { download } from '../../node_modules/@ai-ecoverse/slicc-shared-web/harness/cdn.mjs';
import { addCone, deviceGroups, kernelSource } from '../../src/seed/users.js';
import { memoryFolder } from './fake-crest.mjs';
import { bounded } from './full-storage-security-fixture.mjs';

export const DEVICE = '/mnt/ref-node';
export const LINKED = `${DEVICE}/proj`;
export const SEAT = 'anna';

const lock = JSON.parse(
  await readFile(new URL('../../src/packages/package-lock.json', import.meta.url), 'utf8')
).packages;
const PROGRAMS = ['wasm-bash', 'wasm-coreutils'].map((name) => `node_modules/@ai-ecoverse/${name}`);

class NoVault extends Vault {
  get needed() {
    return false;
  }
}

export async function eventually(check, what, ms = 60_000) {
  const deadline = Date.now() + ms;
  let seen;
  do {
    seen = await check();
    if (seen) return seen;
    await new Promise((resolve) => setTimeout(resolve, 20));
  } while (Date.now() < deadline);
  throw new Error(`${typeof what === 'function' ? await what() : what}, for ${ms} ms`);
}

async function fromDisk(open) {
  const { fetch } = globalThis;
  globalThis.fetch = async (url, options) =>
    String(url).startsWith('file:')
      ? new Response(await readFile(new URL(url)), {
          headers: { 'content-type': 'application/wasm' },
        })
      : fetch(url, options);
  try {
    return await open();
  } finally {
    globalThis.fetch = fetch;
  }
}

function linkedComputer(files, top) {
  const listeners = new Set();
  const link = {
    up: true,
    folder: memoryFolder(files, { numbers: true, top }),
    before: async () => {},
    swap(other) {
      link.folder = memoryFolder(other, { numbers: true, top });
    },
    drop() {
      link.up = false;
      for (const transport of link.folder.transports) transport.hangUp();
    },
    reports() {
      for (const listener of listeners) listener({ all: true });
    },
  };
  const gone = () => Object.assign(new Error('ENOTCONN: the link is down'), { code: 'ENOTCONN' });
  const through =
    (call) =>
    async (...args) => {
      await link.before(...args);
      if (!link.up) throw gone();
      return call(...args);
    };
  const hostfs = async (_source, { readonly }) => {
    if (!link.up) throw gone();
    const made = link.folder.transport(readonly);
    const { call, read, watch, write } = made;
    made.watch = (signal, onEvent, onOpen) => {
      listeners.add(onEvent);
      return watch(signal, onEvent, onOpen).finally(() => listeners.delete(onEvent));
    };
    Object.assign(made, { call: through(call), read: through(read), write: through(write) });
    const { port1, port2 } = new MessageChannel();
    serveHostfsPort(port1, made);
    return { port: port2, capabilities: made.capabilities };
  };
  return { link, hostfs };
}

export async function shareNode(t, { files = {}, storage, top, homes = '/home' } = {}) {
  const { link, hostfs } = linkedComputer(files, top);
  const kernel = await createNodeKernel({ users: 'enforce', hostfs });
  const clients = [];
  const closing = [];
  t.after(async () => {
    for (const close of closing.reverse()) await close();
    for (const client of clients) await client.close({ kill: true }).catch(() => {});
    await kernel.terminate();
  });
  for (const at of PROGRAMS)
    for (const { header, data } of await unpackTar(gunzipSync(await download(lock[at].resolved))))
      if (header.type === 'file')
        await kernel.writeFile(`/${at}/${header.name.replace(/^package\//, '')}`, data);
  await addCone(kernel);
  await deviceGroups(kernel);
  const run = async (command, user) => {
    const as = user && { user, tag: JSON.stringify({ kind: 'user', where: 'terminal:test' }) };
    const ran = await bounded(
      kernel.run(['bash', '-c', command], { cwd: '/', ...as }),
      command,
      60_000
    );
    if (ran.status) throw new Error(`${command}: ${ran.stderr}`);
    return ran.stdout;
  };
  await run(
    `mkdir -p ${LINKED}; chown root:cone /mnt; chmod 750 /mnt; chown cone:cone ${LINKED}; chmod 755 ${DEVICE}`
  );
  const { uid, gid } = (await kernel.users.list()).find(({ name }) => name === 'cone');
  const options = { uid: String(uid), gid: String(gid) };
  const mount = (source = 'ref-node/proj') =>
    kernel.mount({ type: 'hostfs', source, target: LINKED, options });
  const eject = () => kernel.umount(LINKED);
  await mount();

  const source = kernelSource(kernel, undefined, attachKernel, storage);
  const supports = (name) => name === 'mounts-agents-only' || source.supports(name);
  const channel = new MessageChannel();
  serveAdmin(channel.port1, { ...source, supports });
  closing.push(() => channel.port1.close());
  const host = await start(
    { fetch, location: { origin: 'https://slicc.test' }, addEventListener() {} },
    Promise.resolve({ kernel: await kernel.connect(), admin: channel.port2 }),
    {
      attach: async (port) => {
        const client = await attachKernel(port);
        clients.push(client);
        return client;
      },
      model: { provider: 'none', modelId: 'none' },
      providers: [],
      storage: () => fromDisk(openMemorySqliteStorage),
      assets: async () => {
        throw new Error('no assets');
      },
    },
    new NoVault()
  );
  closing.push(() => host.close());
  const ports = new MessageChannel();
  host.connect(ports.port1, {});
  const owner = await connectAgent(ports.port2);
  closing.push(() => owner.close());
  const opened = await owner.control.guestOpen({
    id: SEAT,
    label: 'Anna',
    agentId: 'cone',
    expiresAt: null,
    gates: { messages: 'user', tools: 'user' },
  });
  if (opened.error) throw new Error(JSON.stringify(opened.error));
  const { user } = await accountOf(SEAT);
  const home = `${homes}/${user}`;
  const port = createAgentModel(owner).guestFolders;
  port.list();
  const copy = (path) => port.list().find((folder) => folder.path === path);
  const told = (path) => () => `the copy of ${path} is ${JSON.stringify(copy(path))}`;
  const is = (path, state) => eventually(() => copy(path)?.state === state, told(path));
  const add = async (path) => {
    const { handle, refused } = await port.preview('cone', path);
    if (refused) throw new Error(refused);
    await port.add(SEAT, { preview: handle, secrets: [] });
  };
  const tree = async (folder, as) => {
    const found = {};
    const said = await run(
      `shopt -s globstar dotglob nullglob; cd ${folder}; for f in **; do [ -f "$f" ] && [ ! -L "$f" ] && { IFS= read -rd '' text < "$f"; printf '%s\\0%s\\0' "$f" "$text"; }; done; true`,
      as
    );
    const parts = said.split('\0');
    for (let i = 0; i + 1 < parts.length; i += 2) found[parts[i]] = parts[i + 1];
    return found;
  };
  return { add, copy, eject, home, is, kernel, link, mount, owner, port, run, told, tree, user };
}
