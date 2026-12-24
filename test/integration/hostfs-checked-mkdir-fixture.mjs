import assert from 'node:assert/strict';
import { createNodeKernel, serveHostfsPort } from '@ai-ecoverse/slicc-kernel/node';
import { createExitRouter } from '../../src/seed/exits.js';
import { answerLink, createLinks, frame, OPENED } from '../../src/seed/link.js';
import { FakePeer } from './fake-peer.mjs';

const encoder = new TextEncoder();

const fail = (code, message = code) => Object.assign(new Error(`${code}: ${message}`), { code });

const names = (path) => path.split('/').filter(Boolean);

export class Raw {
  constructor(text) {
    this.text = text;
  }
}

const line = (entry) => (entry instanceof Raw ? entry.text : JSON.stringify(entry));

export function folderHost({ keys = true, mode = 0o40777 } = {}) {
  let made = 0;
  const directory = () => ({ key: `d${++made}`, entries: new Map() });
  const file = (text = '') => ({ text });
  const handles = new Map();
  let opened = 0;
  const root = directory();
  const armed = new Map();
  const at = (path) => {
    let node = root;
    for (const name of names(path)) {
      node = node.entries.get(name);
      if (!node) throw fail('ENOENT', path);
    }
    return node;
  };
  const split = (path) => {
    const all = names(path);
    return [all.slice(0, -1).join('/'), all.at(-1)];
  };
  const attrOf = (node) =>
    node.entries
      ? {
          kind: 'directory',
          size: 0,
          mtime: 0,
          mode,
          ...(keys ? { directoryKey: node.key } : {}),
        }
      : { kind: 'file', size: node.text.length, mtime: 0, mode: 0o100666 };
  const intoOf = (path, parent) => {
    const [dir, name] = split(path);
    const change = armed.get(path);
    armed.delete(path);
    change?.();
    const into = at(dir);
    if (parent !== undefined && into.key !== parent) throw fail('ESTALE', path);
    return { into, name };
  };
  const ops = {
    stat: ({ path }) => attrOf(at(path)),
    list: ({ path }) => [...at(path).entries].map(([name, node]) => ({ name, attr: attrOf(node) })),
    mkdir({ path, parent }) {
      const { into, name } = intoOf(path, parent);
      if (into.entries.has(name)) throw fail('EEXIST', path);
      into.entries.set(name, directory());
      return {};
    },
    open({ path, create, exclusive, truncate, parent }) {
      const { into, name } = intoOf(path, parent);
      const there = into.entries.get(name);
      if (there && create && exclusive) throw fail('EEXIST', path);
      if (!there && !create) throw fail('ENOENT', path);
      const node = there ?? file();
      into.entries.set(name, node);
      if (truncate) node.text = '';
      opened += 1;
      handles.set(opened, node);
      return { fh: opened, attr: attrOf(node), created: !there };
    },
    read: ({ fh, offset, size }) => handles.get(fh).text.slice(offset, offset + size),
    write({ fh, offset }, text) {
      const node = handles.get(fh);
      node.text = node.text.slice(0, offset) + text + node.text.slice(offset + text.length);
      return {};
    },
    release({ fh }) {
      handles.delete(fh);
      return {};
    },
    setattr: () => ({}),
    statfs: () => ({ bsize: 4096, blocks: 1024, bfree: 1024 }),
  };
  return {
    ops,
    keyOf: (path) => at(path).key,
    list: (path) => [...at(path).entries.keys()].sort(),
    make: (path) => ops.mkdir({ path }),
    text: (path) => at(path).text,
    held: () => handles.size,
    put(path, text) {
      const [dir, name] = split(path);
      at(dir).entries.set(name, file(text));
    },
    replace(path) {
      const [dir, name] = split(path);
      const into = at(dir);
      into.entries.set(`${name}-old`, into.entries.get(name));
      into.entries.set(name, directory());
    },
    swap(path) {
      const [dir, name] = split(path);
      at(dir).entries.set(name, directory());
    },
    remove(path) {
      const [dir, name] = split(path);
      at(dir).entries.delete(name);
    },
    move(from, to) {
      const [dir, name] = split(from);
      const [into, as] = split(to);
      const node = at(dir).entries.get(name);
      at(dir).entries.delete(name);
      at(into).entries.set(as, node);
    },
    before: (path, change) => armed.set(path, change),
  };
}

const timers = () => ({ setTimeout: () => 0, clearTimeout() {} });

export function linkedNode({ mounts, hosts, attr = {} }) {
  const calls = [];
  const transports = [];
  const answers = [];
  const links = createLinks({
    router: createExitRouter(),
    makePeer: () => pagePeer,
    timers: timers(),
    serveFs: (port, transport) => {
      transports.push(transport);
      const spied = Object.assign(Object.create(transport), {
        async call(op, body) {
          const answer = await transport.call(op, body);
          answers.push({ transport, op, answer });
          return answer;
        },
      });
      return serveHostfsPort(port, spied);
    },
  });
  let pagePeer;
  let nodeSession;
  let connection = -1;
  const accept = (number) => (meta) => {
    const { kind, mount, op, mounts: watched, ...body } = meta;
    calls.push({ connection: number, mount: mount ?? watched?.join(','), op, ...body });
    if (kind !== 'fs') throw fail('EOPNOTSUPP');
    if (op === 'watch') return { handle: (s) => s.accepted({}) };
    const host = hosts[mount];
    if (!host?.ops[op]) throw fail('ENOSYS', op);
    const failed = attr.fail?.(op, body);
    if (failed) throw fail(failed, body.path);
    if (op === 'write')
      return {
        async handle(s) {
          s.accepted({});
          const chunks = [];
          for (let c = await s.read(); c; c = await s.read()) chunks.push(c);
          host.ops.write(body, Buffer.concat(chunks).toString());
          s.closeWrite();
        },
      };
    const result = host.ops[op](body);
    if (op === 'read')
      return {
        async handle(s) {
          s.accepted({});
          if (result) await s.write(encoder.encode(result));
          s.closeWrite();
        },
      };
    const extra = attr[op]?.(body, result);
    const reset = attr.reset?.(op, body);
    const end = (s) => (reset ? s.reset(reset) : s.closeWrite());
    if (op === 'list')
      return {
        async handle(s) {
          s.accepted({});
          const lines = (extra ?? result).map((entry) => `${line(entry)}\n`);
          if (lines.length) await s.write(encoder.encode(lines.join('')));
          end(s);
        },
      };
    return {
      handle(s) {
        if (extra instanceof Raw) s.channel.send(frame(OPENED, s.id, extra.text));
        else if (Array.isArray(extra) || extra === null) s.accepted(extra);
        else s.accepted({ ...result, ...extra });
        end(s);
      },
    };
  };
  const key = 'remote:node';
  const ports = [];
  return {
    links,
    calls,
    transports,
    answers,
    async grant(source, readonly = false) {
      const grant = await links.fsGrant(source, { readonly });
      ports.push(grant.port);
      return { grant, transport: transports.at(-1) };
    },
    close() {
      links.drop(key, 'the test ended');
      for (const port of ports) port.close();
    },
    async connect() {
      connection += 1;
      pagePeer = new FakePeer();
      const nodePeer = new FakePeer();
      pagePeer.pair(nodePeer);
      const node = answerLink({
        pc: nodePeer,
        send: async (message) => {
          await links.links.get(key)?.offer.receive(message);
        },
        hello: () => ({ name: 'node', host: 'Node', caps: ['fs'], mounts }),
        timers: timers(),
        accept: accept(connection),
      });
      links.start({ key, mode: 'remote', send: (message) => void node.receive(message) });
      nodeSession = await node.linked;
      await links.links.get(key).offer.session.ready;
      return connection;
    },
    async update(mounts) {
      const stream = await nodeSession.open({ kind: 'mounts', mounts }, { shared: true });
      stream.closeWrite();
    },
    creates: (mount) =>
      calls
        .filter((c) => c.op === 'open' && c.create && c.exclusive && c.mount === mount)
        .map(({ path, parent }) => [path, parent]),
    mkdirs: (mount) =>
      calls
        .filter((c) => c.op === 'mkdir' && c.mount === mount)
        .map(({ connection, path, parent }) => ({ connection, path, parent })),
  };
}

const JS = `export default async function main(ctx) {
  try {
    await ctx.fs.mkdir(ctx.argv[1], JSON.parse(ctx.argv[2] ?? '{"recursive":false}'));
    await ctx.write(1, 'ok');
  } catch (err) {
    await ctx.write(1, err.code);
  }
}`;

const CREATE = `export default async function main(ctx) {
  const [, path, exclusive] = ctx.argv;
  try {
    const file = await ctx.open(path, { write: true, create: true, exclusive: exclusive === 'x', mode: 0o644 });
    await file.write(0, new TextEncoder().encode('made'));
    await file.close();
    await ctx.write(1, 'ok');
  } catch (err) {
    await ctx.write(1, err.code);
  }
}`;

export async function kernelOn(t, node) {
  const kernel = await createNodeKernel({
    users: 'enforce',
    hostfs: (source, options) => node.links.fsGrant(source, options),
  });
  t.after(() => kernel.terminate());
  for (const [name, source] of [
    ['mkdir-js', JS],
    ['create-js', CREATE],
  ]) {
    await kernel.writeFile(
      `/node_modules/${name}/package.json`,
      JSON.stringify({ slicc: { commands: { [name]: { abi: 'js', module: 'main.mjs' } } } })
    );
    await kernel.writeFile(`/node_modules/${name}/main.mjs`, source);
  }
  await kernel.users.add({ name: 'bob' });
  const mkdir = async (path, options, as = { user: 'bob' }) => {
    const argv = ['mkdir-js', path, ...(options ? [JSON.stringify(options)] : [])];
    const r = await kernel.run(argv, { cwd: '/', ...as });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout;
  };
  const create = async (path, { user = 'root', exclusive = true } = {}) => {
    const argv = ['create-js', path, ...(exclusive ? ['x'] : [])];
    const r = await kernel.run(argv, { cwd: '/', user });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout;
  };
  const mount = async (source, target, options = {}) => {
    await kernel.writeFile(`${target}/.keep`, '');
    await kernel.mount({ type: 'hostfs', source, target, options });
    const state = (await kernel.mounts()).find((m) => m.target === target)?.state;
    assert.equal(state, 'ok', `${target} is ${state}`);
  };
  return { kernel, mkdir, create, mount };
}

export const MOUNTS = [
  { name: 'proj', capabilities: { checkedMkdir: true, maxIo: 65536 } },
  { name: 'legacy', capabilities: { maxIo: 65536 } },
];
