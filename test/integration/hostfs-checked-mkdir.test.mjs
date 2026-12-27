import assert from 'node:assert/strict';
import { test } from 'node:test';
import { folderHost, kernelOn, linkedNode, MOUNTS } from './hostfs-checked-mkdir-fixture.mjs';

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

test('mkdir -p on a linked folder sends the CLI one mkdir per new directory, with its mode and a parent key only when supported (#2117)', async (t) => {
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
        { op: 'mkdir', path: 'a', mode: 0o755, ...(keyed ? { parent: host.keyOf('') } : {}) },
        { op: 'mkdir', path: 'a/b', mode: 0o755, ...(keyed ? { parent: host.keyOf('a') } : {}) },
        {
          op: 'mkdir',
          path: 'a/b/c',
          mode: 0o750,
          ...(keyed ? { parent: host.keyOf('a/b') } : {}),
        },
        { op: 'mkdir', path: 'm', mode: 0o700, ...(keyed ? { parent: host.keyOf('') } : {}) },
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
