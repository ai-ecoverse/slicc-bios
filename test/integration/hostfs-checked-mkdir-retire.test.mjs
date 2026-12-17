import assert from 'node:assert/strict';
import { test } from 'node:test';
import { folderHost, kernelOn, linkedNode, Raw } from './hostfs-checked-mkdir-fixture.mjs';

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
