import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createNodeKernel, serveHostfsPort } from '@ai-ecoverse/slicc-kernel/node';
import { createExitRouter } from '../../src/seed/exits.js';
import { answerLink, createLinks, frame, OPENED } from '../../src/seed/link.js';
import { FakePeer } from './fake-peer.mjs';

const encoder = new TextEncoder();

const fail = (code, message = code) => Object.assign(new Error(`${code}: ${message}`), { code });

const names = (path) => path.split('/').filter(Boolean);

class Raw {
  constructor(text) {
    this.text = text;
  }
}

const line = (entry) => (entry instanceof Raw ? entry.text : JSON.stringify(entry));

function folderHost({ keys = true, mode = 0o40777 } = {}) {
  let made = 0;
  const directory = () => ({ key: `d${++made}`, entries: new Map() });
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
  const attrOf = (node) => ({
    kind: 'directory',
    size: 0,
    mtime: 0,
    mode,
    ...(keys ? { directoryKey: node.key } : {}),
  });
  const ops = {
    stat: ({ path }) => attrOf(at(path)),
    list: ({ path }) => [...at(path).entries].map(([name, node]) => ({ name, attr: attrOf(node) })),
    mkdir({ path, parent }) {
      const [dir, name] = split(path);
      const change = armed.get(path);
      armed.delete(path);
      change?.();
      const into = at(dir);
      if (parent !== undefined && into.key !== parent) throw fail('ESTALE', path);
      if (into.entries.has(name)) throw fail('EEXIST', path);
      into.entries.set(name, directory());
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

function linkedNode({ mounts, hosts, attr = {} }) {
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
    const result = host.ops[op](body);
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

async function kernelOn(t, node) {
  const kernel = await createNodeKernel({
    users: 'enforce',
    hostfs: (source, options) => node.links.fsGrant(source, options),
  });
  t.after(() => kernel.terminate());
  await kernel.writeFile(
    '/node_modules/mkdir-js/package.json',
    JSON.stringify({ slicc: { commands: { 'mkdir-js': { abi: 'js', module: 'main.mjs' } } } })
  );
  await kernel.writeFile('/node_modules/mkdir-js/main.mjs', JS);
  await kernel.users.add({ name: 'bob' });
  const mkdir = async (path, options, as = { user: 'bob' }) => {
    const argv = ['mkdir-js', path, ...(options ? [JSON.stringify(options)] : [])];
    const r = await kernel.run(argv, { cwd: '/', ...as });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout;
  };
  const mount = async (source, target) => {
    await kernel.writeFile(`${target}/.keep`, '');
    await kernel.mount({ type: 'hostfs', source, target });
    const state = (await kernel.mounts()).find((m) => m.target === target)?.state;
    assert.equal(state, 'ok', `${target} is ${state}`);
  };
  return { kernel, mkdir, mount };
}

const MOUNTS = [
  { name: 'proj', capabilities: { checkedMkdir: true, maxIo: 65536 } },
  { name: 'legacy', capabilities: { maxIo: 65536 } },
];

test('a linked folder that advertises checkedMkdir gets the kernel’s guarded mkdir bound to the parent the host keyed, end to end (#2117)', async (t) => {
  const proj = folderHost();
  const legacy = folderHost();
  proj.make('shared');
  legacy.make('shared');
  const node = linkedNode({ mounts: MOUNTS, hosts: { proj, legacy } });
  await node.connect();
  t.after(() => node.close());
  const { mkdir, mount } = await kernelOn(t, node);
  await mount('node/proj', '/mnt/h');
  await mount('node/legacy', '/mnt/l');
  assert.deepEqual(
    node.transports.map((transport) => transport.capabilities),
    [{ checkedMkdir: true, maxIo: 65536 }, { maxIo: 65536 }]
  );

  assert.equal(await mkdir('/mnt/h/shared/made'), 'ok');
  assert.deepEqual(node.mkdirs('proj'), [
    { connection: 0, path: 'shared/made', parent: proj.keyOf('shared') },
  ]);
  const [checked, plain] = node.transports;
  const forwarded = node.answers
    .filter(({ transport, op }) => transport === checked && op === 'stat')
    .map(({ answer }) => answer.directoryKey);
  assert.ok(forwarded.includes(proj.keyOf('shared')), JSON.stringify(forwarded));

  const parent = proj.keyOf('shared');
  proj.before('shared/late', () => proj.replace('shared'));
  assert.equal(await mkdir('/mnt/h/shared/late'), 'ESTALE');
  assert.deepEqual(node.mkdirs('proj').at(-1), { connection: 0, path: 'shared/late', parent });
  assert.deepEqual(proj.list('shared'), []);
  assert.deepEqual(proj.list('shared-old'), ['made']);

  assert.equal(await mkdir('/mnt/l/shared/nested'), 'EACCES');
  assert.equal(await mkdir('/mnt/l/top'), 'ok');
  assert.deepEqual(node.mkdirs('legacy'), [{ connection: 0, path: 'top', parent: undefined }]);
  assert.deepEqual(
    node.answers
      .filter(({ transport }) => transport === plain)
      .flatMap(({ op, answer }) => (op === 'list' ? answer.entries.map((e) => e.attr) : [answer]))
      .filter((answer) => answer && 'directoryKey' in answer),
    []
  );
});

test('a grant carries checkedMkdir only when the CLI’s HELLO says exactly true, and a folder without it keeps the legacy mkdir and never sends a key on (#2117)', async (t) => {
  const said = { yes: true, text: 'true', one: 1, object: {}, nothing: null, no: false };
  const hosts = Object.fromEntries(Object.keys(said).map((name) => [name, folderHost()]));
  for (const host of Object.values(hosts)) host.make('shared');
  const node = linkedNode({
    mounts: Object.entries(said).map(([name, checkedMkdir]) => ({
      name,
      capabilities: { checkedMkdir, ranges: true, extra: 1 },
    })),
    hosts,
  });
  await node.connect();
  t.after(() => node.close());
  for (const name of Object.keys(said)) {
    const { grant, transport } = await node.grant(`node/${name}`);
    const expected = { ranges: true, extra: 1, ...(name === 'yes' ? { checkedMkdir: true } : {}) };
    assert.deepEqual(grant.capabilities, expected, name);
    assert.deepEqual(transport.capabilities, expected, name);
  }

  const { transport } = await node.grant('node/text');
  const stat = await transport.call('stat', { path: 'shared' });
  assert.deepEqual(stat, { kind: 'directory', size: 0, mtime: 0, mode: 0o40777 });
  const { entries } = await transport.call('list', { path: '' });
  assert.deepEqual(entries, [{ name: 'shared', attr: stat }]);
  const key = hosts.text.keyOf('shared');
  await assert.rejects(transport.call('mkdir', { path: 'shared/x', parent: key }), {
    code: 'ENOTSUP',
  });
  await transport.call('mkdir', { path: 'shared/y' });
  assert.deepEqual(node.mkdirs('text'), [{ connection: 0, path: 'shared/y', parent: undefined }]);
  assert.deepEqual(hosts.text.list('shared'), ['y']);
});

test('a parent key from another grant, another folder, an earlier link, another path or a later look-up is refused with ESTALE and never reaches the CLI (#2117)', async (t) => {
  const proj = folderHost();
  const other = folderHost();
  proj.make('shared');
  proj.make('a');
  proj.make('file');
  other.make('a');
  other.make('shared');
  const long = 'k'.repeat(1025);
  const node = linkedNode({
    mounts: [
      { name: 'proj', capabilities: { checkedMkdir: true } },
      { name: 'other', capabilities: { checkedMkdir: true } },
    ],
    hosts: { proj, other },
    attr: {
      stat: ({ path }) =>
        ({ file: { kind: 'file', directoryKey: 'file-key' }, a: { directoryKey: long } })[path],
      list: ({ path }, listed) =>
        path === ''
          ? [
              ...listed,
              { name: '..', attr: { kind: 'directory', directoryKey: 'dots' } },
              { name: 'x/y', attr: { kind: 'directory', directoryKey: 'slash' } },
              { name: 'nul\0', attr: { kind: 'directory', directoryKey: 'nul' } },
              { name: '', attr: { kind: 'directory', directoryKey: 'empty' } },
            ]
          : listed,
    },
  });
  await node.connect();
  t.after(() => node.close());
  const { transport: first } = await node.grant('node/proj');
  const { transport: again } = await node.grant('node/proj');
  const { transport: foreign } = await node.grant('node/other');
  const refused = (transport, path, parent) =>
    assert.rejects(transport.call('mkdir', { path, parent }), { code: 'ESTALE' }, path);

  const key = (await first.call('stat', { path: 'shared' })).directoryKey;
  assert.equal(key, proj.keyOf('shared'));
  await refused(again, 'shared/x', key);
  await refused(foreign, 'shared/x', key);
  await refused(first, 'a/x', key);
  await refused(first, 'shared/deeper/x', key);
  await refused(first, 'x', key);
  assert.notEqual(other.keyOf('shared'), key);
  await foreign.call('stat', { path: 'shared' });
  await refused(first, 'shared/x', other.keyOf('shared'));
  await refused(again, 'shared/x', other.keyOf('shared'));
  await refused(first, 'shared/x', 'd999');
  await refused(first, 'shared/x', 42);

  assert.deepEqual(await first.call('stat', { path: 'file' }), {
    kind: 'file',
    size: 0,
    mtime: 0,
    mode: 0o40777,
  });
  await refused(first, 'file/x', 'file-key');
  assert.equal('directoryKey' in (await first.call('stat', { path: 'a' })), false);
  await refused(first, 'a/x', long);
  const top = await first.call('list', { path: '' });
  assert.deepEqual(
    top.entries.filter((entry) => !('directoryKey' in entry.attr)).map((entry) => entry.name),
    ['..', 'x/y', 'nul\0', '']
  );
  await refused(first, 'x/y/z', 'slash');

  proj.replace('shared');
  const { entries: relisted } = await first.call('list', { path: '' });
  const later = relisted.find((entry) => entry.name === 'shared').attr.directoryKey;
  assert.equal(later, proj.keyOf('shared'));
  assert.notEqual(later, key);
  await refused(first, 'shared/x', key);
  assert.deepEqual(node.mkdirs('proj'), []);
  assert.deepEqual(node.mkdirs('other'), []);

  await first.call('mkdir', { path: 'shared/x', parent: later });
  const { entries } = await first.call('list', { path: 'shared' });
  const listed = entries.find((entry) => entry.name === 'x').attr.directoryKey;
  assert.equal(listed, proj.keyOf('shared/x'));
  await first.call('mkdir', { path: 'shared/x/y', parent: listed });
  const root = (await first.call('stat', { path: '' })).directoryKey;
  await first.call('mkdir', { path: 'top', parent: root });
  assert.deepEqual(node.mkdirs('proj'), [
    { connection: 0, path: 'shared/x', parent: later },
    { connection: 0, path: 'shared/x/y', parent: listed },
    { connection: 0, path: 'top', parent: proj.keyOf('') },
  ]);
  await refused(first, 'shared/z', later);
  await refused(first, 'shared/x/z', listed);
  assert.equal((await first.call('stat', { path: 'shared' })).directoryKey, later);

  node.links.drop('remote:node', 'the test dropped the link');
  await assert.rejects(first.call('mkdir', { path: 'shared/z', parent: later }), {
    code: 'ENOTCONN',
  });
  await node.connect();
  const { transport: next } = await node.grant('node/proj');
  await refused(next, 'shared/z', later);
  assert.deepEqual(
    node.mkdirs('proj').filter((c) => c.path === 'shared/z'),
    []
  );
  assert.equal((await next.call('stat', { path: 'shared' })).directoryKey, later);
  await next.call('mkdir', { path: 'shared/z', parent: later });
  assert.deepEqual(node.mkdirs('proj').at(-1), { connection: 1, path: 'shared/z', parent: later });
});

test('a grant keeps the last 4096 parent keys it forwarded, so the oldest is refused once more come (#2117)', async (t) => {
  const host = folderHost();
  host.make('shared');
  host.make('wide');
  for (let n = 0; n < 4096; n += 1) host.make(`wide/w${n}`);
  const node = linkedNode({
    mounts: [{ name: 'proj', capabilities: { checkedMkdir: true } }],
    hosts: { proj: host },
  });
  await node.connect();
  t.after(() => node.close());
  const { transport } = await node.grant('node/proj');
  const shared = (await transport.call('stat', { path: 'shared' })).directoryKey;
  const { entries } = await transport.call('list', { path: 'wide' });
  assert.equal(entries.length, 4096);
  const key = (name) => entries.find((entry) => entry.name === name).attr.directoryKey;
  await assert.rejects(transport.call('mkdir', { path: 'shared/x', parent: shared }), {
    code: 'ESTALE',
  });
  assert.equal((await transport.call('stat', { path: 'shared' })).directoryKey, shared);
  await assert.rejects(transport.call('mkdir', { path: 'wide/w0/x', parent: key('w0') }), {
    code: 'ESTALE',
  });
  await transport.call('mkdir', { path: 'wide/w1/x', parent: key('w1') });
  await transport.call('mkdir', { path: 'wide/w4095/x', parent: key('w4095') });
  await transport.call('mkdir', { path: 'shared/x', parent: shared });
  assert.deepEqual(
    node.mkdirs('proj').map((c) => c.path),
    ['wide/w1/x', 'wide/w4095/x', 'shared/x']
  );
});

test('mkdir -p and a mode on a linked folder reach the CLI as before, one mkdir per new directory, with only a checked parent added (#2117)', async (t) => {
  const proj = folderHost({ mode: 0o40755 });
  const legacy = folderHost({ mode: 0o40755, keys: false });
  const node = linkedNode({ mounts: MOUNTS, hosts: { proj, legacy } });
  await node.connect();
  t.after(() => node.close());
  const { mkdir, mount } = await kernelOn(t, node);
  await mount('node/proj', '/mnt/h');
  await mount('node/legacy', '/mnt/l');
  const root = { user: 'root' };
  for (const [target, name, host] of [
    ['/mnt/h', 'proj', proj],
    ['/mnt/l', 'legacy', legacy],
  ]) {
    assert.equal(await mkdir(`${target}/a/b/c`, { recursive: true, mode: 0o750 }, root), 'ok');
    assert.equal(await mkdir(`${target}/m`, { recursive: false, mode: 0o700 }, root), 'ok');
    assert.equal(await mkdir(`${target}/a/b/c`, { recursive: true }, root), 'ok');
    assert.deepEqual(host.list('a/b'), ['c'], name);
    assert.deepEqual(host.list(''), ['a', 'm'], name);
    const keyed = name === 'proj';
    assert.deepEqual(
      node.calls
        .filter((c) => c.op === 'mkdir' && c.mount === name)
        .map(({ connection: _, mount: __, ...call }) => call),
      [
        { op: 'mkdir', path: 'a', ...(keyed ? { parent: host.keyOf('') } : {}) },
        { op: 'mkdir', path: 'a/b', ...(keyed ? { parent: host.keyOf('a') } : {}) },
        { op: 'mkdir', path: 'a/b/c', ...(keyed ? { parent: host.keyOf('a/b') } : {}) },
        { op: 'mkdir', path: 'm', ...(keyed ? { parent: host.keyOf('') } : {}) },
      ],
      name
    );
  }

  for (const source of ['node/proj', 'node/legacy']) {
    const { transport } = await node.grant(source);
    await transport.call('mkdir', { path: `${source.slice(5)}-x`, mode: 0o700, recursive: true });
  }
  assert.deepEqual(
    node.calls
      .filter((c) => c.op === 'mkdir' && c.path.endsWith('-x'))
      .map(({ connection: _, ...call }) => call),
    [
      { mount: 'proj', op: 'mkdir', path: 'proj-x', mode: 0o700, recursive: true },
      { mount: 'legacy', op: 'mkdir', path: 'legacy-x', mode: 0o700, recursive: true },
    ]
  );
});

const checkedNode = async (t, names, extra = {}) => {
  const hosts = Object.fromEntries(names.map((name) => [name, folderHost()]));
  const node = linkedNode({
    mounts: names.map((name) => ({ name, capabilities: { checkedMkdir: true } })),
    hosts,
    ...extra,
  });
  await node.connect();
  t.after(() => node.close());
  return { node, hosts };
};

const refuses = (transport, path, parent, code = 'ESTALE') =>
  assert.rejects(transport.call('mkdir', { path, parent }), { code }, path);

test('a directory a listing reports anew at the same name, spaces and Unicode included, takes its old key and every key below it out of use, as one that vanished or moved does (#2117)', async (t) => {
  const { node, hosts } = await checkedNode(t, ['proj']);
  const host = hosts.proj;
  const names = ['Team Docs', 'Ünïcødé 📁 ✓', 'tab\tand-dash', 'gone', 'kept'];
  for (const name of names) {
    host.make(name);
    host.make(`${name}/sub`);
  }
  const { transport } = await node.grant('node/proj');
  const key = async (path) => (await transport.call('stat', { path })).directoryKey;
  const old = {};
  for (const name of names) old[name] = { at: await key(name), sub: await key(`${name}/sub`) };
  assert.deepEqual(
    Object.values(old).flatMap(({ at, sub }) => [at, sub]),
    names.flatMap((name) => [host.keyOf(name), host.keyOf(`${name}/sub`)])
  );

  for (const name of names.slice(0, 3)) host.swap(name);
  host.remove('gone');
  const { entries } = await transport.call('list', { path: '' });
  assert.deepEqual(
    entries.map((entry) => entry.name).sort(),
    names.filter((n) => n !== 'gone').sort()
  );
  for (const entry of entries) assert.equal(entry.attr.directoryKey, host.keyOf(entry.name));
  const everyKey = JSON.stringify(node.answers.slice(-1));
  for (const name of [...names.slice(0, 3), 'gone']) {
    assert.ok(!everyKey.includes(`"${old[name].at}"`), name);
    await refuses(transport, `${name}/x`, old[name].at);
    await refuses(transport, `${name}/sub/x`, old[name].sub);
  }
  await transport.call('mkdir', { path: 'kept/sub/x', parent: old.kept.sub });
  for (const name of names.slice(0, 3))
    await transport.call('mkdir', { path: `${name}/new`, parent: host.keyOf(name) });
  assert.deepEqual(
    node.mkdirs('proj').map(({ path, parent }) => [path, parent]),
    [
      ['kept/sub/x', old.kept.sub],
      ...names.slice(0, 3).map((name) => [`${name}/new`, host.keyOf(name)]),
    ]
  );

  host.make('p');
  host.make('p/c');
  const p = await key('p');
  const c = await key('p/c');
  host.swap('p');
  assert.notEqual(await key('p'), p);
  await refuses(transport, 'p/c/x', c);

  host.make('a');
  host.make('a/b');
  host.make('a/b/c');
  const b = await key('a/b');
  const bc = await key('a/b/c');
  host.move('a/b', 'a/z');
  assert.equal(await key('a/z'), b);
  await refuses(transport, 'a/b/x', b);
  await refuses(transport, 'a/b/c/x', bc);
  await refuses(transport, 'a/z/c/x', bc);
  await transport.call('mkdir', { path: 'a/z/x', parent: b });
  assert.deepEqual(node.mkdirs('proj').at(-1), { connection: 0, path: 'a/z/x', parent: b });
  assert.equal(node.mkdirs('proj').length, 5);
});

test('a key kept only for a descendant goes out of use when a reply shows an ancestor missing, a file, keyless or of an identity it can’t compare, or a stat or list fails with ENOENT or ENOTDIR, and no such mkdir reaches the CLI (#2117)', async (t) => {
  const odd = new Map();
  const failing = new Map();
  const { node, hosts } = await checkedNode(t, ['proj'], {
    attr: {
      stat: ({ path }) => odd.get(path),
      list: ({ path }, listed) =>
        path === 'v'
          ? listed.map((entry) =>
              entry.name === 'four' ? { name: 'four', attr: { kind: 'file', size: 0 } } : entry
            )
          : listed,
      fail: (_, { path }) => failing.get(path),
    },
  });
  const host = hosts.proj;
  const cases = ['file', 'keyless', 'unknown', 'gone', 'self', 'listed', 'notdir', 'kept'];
  const leaves = ['v/one/sub', 'v/two/a/b', 'v/three/sub', 'v/four/sub'];
  for (const name of ['v', 'v/one', 'v/two', 'v/two/a', 'v/three', 'v/four', ...cases])
    host.make(name);
  for (const path of [...leaves, ...cases.map((n) => `${n}/sub`)]) host.make(path);
  const { transport } = await node.grant('node/proj');
  const key = async (path) => (await transport.call('stat', { path })).directoryKey;
  const kept = await key('kept');
  const three = await key('v/three');
  const sub = {};
  for (const path of [...leaves, ...cases.map((n) => `${n}/sub`)]) sub[path] = await key(path);
  assert.deepEqual(
    node.calls
      .filter((c) => c.op === 'stat')
      .map((c) => c.path)
      .filter((p) => !p.includes('/')),
    ['kept']
  );

  host.remove('v/one');
  host.remove('v/two');
  const { entries } = await transport.call('list', { path: 'v' });
  assert.deepEqual(
    entries.map((entry) => [entry.name, entry.attr.kind]),
    [
      ['three', 'directory'],
      ['four', 'file'],
    ]
  );
  odd.set('file', { kind: 'file', directoryKey: 'file-key' });
  assert.equal('directoryKey' in (await transport.call('stat', { path: 'file' })), false);
  odd.set('keyless', { directoryKey: 7 });
  assert.equal('directoryKey' in (await transport.call('stat', { path: 'keyless' })), false);
  assert.equal(await key('unknown'), host.keyOf('unknown'));
  host.remove('gone');
  await assert.rejects(transport.call('stat', { path: 'gone' }), { code: 'ENOENT' });
  host.remove('self/sub');
  await assert.rejects(transport.call('stat', { path: 'self/sub' }), { code: 'ENOENT' });
  host.remove('listed');
  await assert.rejects(transport.call('list', { path: 'listed' }), { code: 'ENOENT' });
  failing.set('notdir/sub', 'ENOTDIR');
  await assert.rejects(transport.call('stat', { path: 'notdir/sub' }), { code: 'ENOTDIR' });
  failing.set('kept/sub', 'EIO');
  await assert.rejects(transport.call('stat', { path: 'kept/sub' }), { code: 'EIO' });

  for (const path of [
    'v/one/sub',
    'v/two/a/b',
    'v/four/sub',
    ...cases.slice(0, -1).map((n) => `${n}/sub`),
  ])
    await refuses(transport, `${path}/x`, sub[path]);
  assert.deepEqual(node.mkdirs('proj'), []);

  await transport.call('mkdir', { path: 'v/three/sub/x', parent: sub['v/three/sub'] });
  await transport.call('mkdir', { path: 'v/three/y', parent: three });
  await transport.call('mkdir', { path: 'kept/sub/x', parent: sub['kept/sub'] });
  await transport.call('mkdir', { path: 'kept/y', parent: kept });
  assert.equal(await key('unknown/sub'), sub['unknown/sub']);
  await transport.call('mkdir', { path: 'unknown/sub/x', parent: sub['unknown/sub'] });
  assert.deepEqual(
    node.mkdirs('proj').map(({ path, parent }) => [path, parent]),
    [
      ['v/three/sub/x', sub['v/three/sub']],
      ['v/three/y', three],
      ['kept/sub/x', sub['kept/sub']],
      ['kept/y', kept],
      ['unknown/sub/x', sub['unknown/sub']],
    ]
  );
});

test('a stat or list the CLI resets with ENOENT or ENOTDIR after it opened retires its path and every key below it, while a transient EIO keeps them (#2117)', async (t) => {
  const resets = new Map();
  const { node, hosts } = await checkedNode(t, ['proj'], {
    attr: { reset: (_, { path }) => resets.get(path) },
  });
  const host = hosts.proj;
  const roots = ['listed', 'notdir', 'stated', 'self', 'flaky', 'flakystat'];
  for (const name of roots)
    for (const path of [name, `${name}/sub`, `${name}/new`]) host.make(path);
  const { transport } = await node.grant('node/proj');
  const sub = {};
  for (const name of roots)
    sub[name] = (await transport.call('stat', { path: `${name}/sub` })).directoryKey;
  assert.deepEqual(
    roots.map((name) => sub[name]),
    roots.map((name) => host.keyOf(`${name}/sub`))
  );

  const before = node.calls.length;
  for (const [op, path, code] of [
    ['list', 'listed', 'ENOENT'],
    ['list', 'notdir', 'ENOTDIR'],
    ['stat', 'stated', 'ENOENT'],
    ['stat', 'self/sub', 'ENOENT'],
    ['list', 'flaky', 'EIO'],
    ['stat', 'flakystat/sub', 'EIO'],
  ]) {
    resets.set(path, code);
    await assert.rejects(transport.call(op, { path }), { code }, path);
  }
  assert.deepEqual(
    node.calls.slice(before).map((c) => [c.op, c.path]),
    [
      ['list', 'listed'],
      ['list', 'notdir'],
      ['stat', 'stated'],
      ['stat', 'self/sub'],
      ['list', 'flaky'],
      ['stat', 'flakystat/sub'],
    ]
  );

  for (const name of ['listed', 'notdir', 'stated', 'self'])
    await refuses(transport, `${name}/sub/x`, sub[name]);
  for (const name of ['listed', 'notdir', 'flaky'])
    await refuses(transport, `${name}/new/x`, host.keyOf(`${name}/new`));
  assert.deepEqual(node.mkdirs('proj'), []);
  await transport.call('mkdir', { path: 'flaky/sub/x', parent: sub.flaky });
  await transport.call('mkdir', { path: 'flakystat/sub/x', parent: sub.flakystat });
  assert.deepEqual(
    node.mkdirs('proj').map(({ path, parent }) => [path, parent]),
    [
      ['flaky/sub/x', sub.flaky],
      ['flakystat/sub/x', sub.flakystat],
    ]
  );
});

test('a port body cannot reroute a call: the grant’s kind, folder, op and read-only win, and only a mkdir carries a parent, which is the one checked; mode and recursive still pass (#2117)', async (t) => {
  const { node, hosts } = await checkedNode(t, ['proj', 'other']);
  for (const host of Object.values(hosts)) host.make('shared');
  const { transport } = await node.grant('node/proj');
  const key = (await transport.call('stat', { path: 'shared' })).directoryKey;
  const before = node.calls.length;
  await transport.call('mkdir', {
    path: 'shared/x',
    parent: key,
    kind: 'cdp',
    mount: 'other',
    op: 'rmdir',
    mode: 0o700,
    recursive: true,
  });
  await refuses(transport, 'shared/y', 'd999');
  const stat = await transport.call('stat', {
    path: 'shared',
    kind: 'agent',
    mount: 'other',
    op: 'mkdir',
    parent: key,
  });
  assert.equal(stat.directoryKey, key);
  await transport.call('setattr', { path: 'shared', parent: key, op: 'mkdir', mode: 0o755 });
  const { transport: readonly } = await node.grant('node/proj', true);
  await readonly.call('stat', { path: 'shared', readonly: false, mount: 'other' });
  assert.deepEqual(
    node.calls.slice(before).map(({ connection: _, ...call }) => call),
    [
      { mount: 'proj', op: 'mkdir', path: 'shared/x', parent: key, mode: 0o700, recursive: true },
      { mount: 'proj', op: 'stat', path: 'shared' },
      { mount: 'proj', op: 'setattr', path: 'shared', mode: 0o755 },
      { mount: 'proj', op: 'stat', path: 'shared', readonly: true },
    ]
  );
  assert.deepEqual(hosts.proj.list('shared'), ['x']);
  assert.deepEqual(hosts.other.list('shared'), []);
});

test('a listing is checked whole before any of its keys is kept, so one malformed entry, attribute, name, line or a name listed twice part-way through fails it with EPROTO, as a stat answer that is null, empty, no record or no JSON does, keeping no key and changing none (#2117)', async (t) => {
  const listing = { bad: null, relabel: true, stat: undefined };
  const { node, hosts } = await checkedNode(t, ['proj'], {
    attr: {
      stat: ({ path }) => (path === 'wide/c' ? listing.stat : undefined),
      list: ({ path }, listed) => {
        if (path !== 'wide') return listed;
        const entries = listed.map((entry) =>
          entry.name === 'c' && listing.relabel
            ? { ...entry, attr: { ...entry.attr, directoryKey: 'relabelled' } }
            : entry
        );
        return listing.bad === undefined
          ? entries
          : [...entries.slice(0, 2), listing.bad, ...entries.slice(2)];
      },
    },
  });
  const host = hosts.proj;
  for (const name of ['wide', 'wide/a', 'wide/b', 'wide/c', 'wide/d']) host.make(name);
  const { transport } = await node.grant('node/proj');
  const kept = (await transport.call('stat', { path: 'wide/c' })).directoryKey;
  const shapes = [
    null,
    7,
    'text',
    ['a'],
    { name: 'e' },
    { name: 'e', attr: null },
    { name: 'e', attr: [] },
    { name: 'e', attr: ['kind', 'directory'] },
    { name: 5, attr: { kind: 'directory' } },
    { attr: { kind: 'directory' } },
    { name: 'a', attr: { kind: 'directory' } },
    { name: 'd', attr: { kind: 'directory', directoryKey: 'twin' } },
    new Raw('{"name": "e", "attr":'),
    new Raw('not json'),
  ];
  for (const bad of shapes) {
    listing.bad = bad;
    await assert.rejects(transport.call('list', { path: 'wide' }), { code: 'EPROTO' });
    for (const name of ['a', 'b', 'd'])
      await refuses(transport, `wide/${name}/x`, host.keyOf(`wide/${name}`));
    await refuses(transport, 'wide/c/x', 'relabelled');
  }
  for (const stat of [['kind', 'directory'], [], null, new Raw('{"kind":'), new Raw('')]) {
    listing.stat = stat;
    await assert.rejects(transport.call('stat', { path: 'wide/c' }), { code: 'EPROTO' });
  }
  listing.stat = undefined;
  await transport.call('mkdir', { path: 'wide/c/x', parent: kept });
  assert.deepEqual(node.mkdirs('proj'), [{ connection: 0, path: 'wide/c/x', parent: kept }]);

  listing.bad = undefined;
  const { entries } = await transport.call('list', { path: 'wide' });
  assert.deepEqual(
    entries.map((entry) => [entry.name, entry.attr.directoryKey]),
    [
      ['a', host.keyOf('wide/a')],
      ['b', host.keyOf('wide/b')],
      ['c', 'relabelled'],
      ['d', host.keyOf('wide/d')],
    ]
  );
  await refuses(transport, 'wide/c/y', kept);
  await transport.call('mkdir', { path: 'wide/a/x', parent: host.keyOf('wide/a') });
  assert.deepEqual(node.mkdirs('proj').at(-1), {
    connection: 0,
    path: 'wide/a/x',
    parent: host.keyOf('wide/a'),
  });
  assert.equal(node.mkdirs('proj').length, 2);
});

test('a live folder update that removes a folder or takes its checkedMkdir away retires every mkdir of every grant of it while its port stays open, and a grant that started without it keeps its plain mkdir (#2117)', async (t) => {
  const proj = folderHost();
  const other = folderHost();
  const steady = folderHost();
  const legacy = folderHost();
  for (const host of [proj, other, steady, legacy]) host.make('shared');
  const checked = { checkedMkdir: true };
  const mounts = [
    { name: 'proj', capabilities: checked },
    { name: 'other', capabilities: checked },
    { name: 'steady', capabilities: checked },
    { name: 'legacy', capabilities: {} },
  ];
  const node = linkedNode({ mounts, hosts: { proj, other, steady, legacy } });
  await node.connect();
  t.after(() => node.close());
  const { kernel, mkdir, mount } = await kernelOn(t, node);
  await mount('node/proj', '/mnt/h');
  assert.equal(await mkdir('/mnt/h/shared/before'), 'ok');
  const [mounted] = node.transports;
  const { transport: removed } = await node.grant('node/other');
  const { transport: kept } = await node.grant('node/steady');
  const { transport: plain } = await node.grant('node/legacy');
  const removedKey = (await removed.call('stat', { path: 'shared' })).directoryKey;
  const keptKey = (await kept.call('stat', { path: 'shared' })).directoryKey;

  await node.update([
    { name: 'proj', capabilities: { checkedMkdir: 'yes', maxIo: 65536 } },
    { name: 'steady', capabilities: checked },
  ]);
  assert.equal(mounted.gone, false);
  assert.equal((await kernel.mounts()).find((m) => m.target === '/mnt/h').state, 'ok');
  assert.equal(await mkdir('/mnt/h/shared/after'), 'ENOTSUP');
  assert.deepEqual(proj.list('shared'), ['before']);
  assert.deepEqual(mounted.capabilities, {});
  assert.equal('directoryKey' in (await mounted.call('stat', { path: 'shared' })), false);
  await assert.rejects(mounted.call('mkdir', { path: 'plain' }), { code: 'ENOTSUP' });
  await plain.call('mkdir', { path: 'one' });
  assert.equal(await mkdir('/mnt/h/top', { recursive: false }, { user: 'root' }), 'ENOTSUP');
  assert.deepEqual(proj.list(''), ['shared']);

  await refuses(removed, 'shared/x', removedKey, 'ENOTSUP');
  await assert.rejects(removed.call('mkdir', { path: 'plain' }), { code: 'ENOTSUP' });
  await node.update(mounts);
  await refuses(removed, 'shared/x', removedKey, 'ENOTSUP');
  await assert.rejects(removed.call('mkdir', { path: 'plain' }), { code: 'ENOTSUP' });
  await node.update(mounts.filter((m) => m.name !== 'legacy'));
  await plain.call('mkdir', { path: 'two' });
  assert.deepEqual(plain.capabilities, {});
  assert.equal('directoryKey' in (await removed.call('stat', { path: 'shared' })), false);
  assert.deepEqual(removed.capabilities, {});
  await kept.call('mkdir', { path: 'shared/x', parent: keptKey });
  const { transport: again, grant } = await node.grant('node/other');
  assert.deepEqual(grant.capabilities, checked);
  const fresh = (await again.call('stat', { path: 'shared' })).directoryKey;
  await again.call('mkdir', { path: 'shared/x', parent: fresh });
  assert.deepEqual(
    ['proj', 'other', 'steady', 'legacy'].map((name) =>
      node.mkdirs(name).map((c) => [c.path, c.parent])
    ),
    [
      [['shared/before', proj.keyOf('shared')]],
      [['shared/x', fresh]],
      [['shared/x', keptKey]],
      [
        ['one', undefined],
        ['two', undefined],
      ],
    ]
  );
});
