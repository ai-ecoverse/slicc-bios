import assert from 'node:assert/strict';
import { test } from 'node:test';
import { folderHost, kernelOn, linkedNode } from './hostfs-checked-mkdir-fixture.mjs';

const BOTH = { checkedMkdir: true, checkedCreate: true };
const CONE = { uid: '1000', gid: '1000' };

const nodeWith = async (t, folders) => {
  const hosts = Object.fromEntries(
    Object.keys(folders).map((name) => [name, folderHost({ mode: 0o40755 })])
  );
  for (const host of Object.values(hosts)) host.make('sub');
  const mounts = Object.entries(folders).map(([name, capabilities]) => ({ name, capabilities }));
  const node = linkedNode({ mounts, hosts });
  await node.connect();
  t.after(() => node.close());
  return { node, hosts, mounts };
};

const request = (path, parent, more = {}) => ({
  path,
  write: true,
  create: true,
  exclusive: true,
  truncate: false,
  ...(parent === undefined ? {} : { parent }),
  ...more,
});

const keyAt = async (transport, path) => (await transport.call('stat', { path })).directoryKey;

const refuses = (transport, body, code) =>
  assert.rejects(transport.call('open', body), { code }, JSON.stringify(body));

const opens = (node) => node.calls.filter((c) => c.op === 'open');

test('root creates files below the top level of a cone’s linked folder when the CLI offers checkedCreate, each bound to the parent the host keyed; without the offer it stays EACCES and no parent is sent (#3043)', async (t) => {
  const { node, hosts } = await nodeWith(t, { proj: BOTH, legacy: { checkedMkdir: true } });
  const { proj, legacy } = hosts;
  const { create, mount } = await kernelOn(t, node);
  await mount('node/proj', '/mnt/h', CONE);
  await mount('node/legacy', '/mnt/l', CONE);

  const key = proj.keyOf('sub');
  assert.equal(await create('/mnt/h/sub/new.txt'), 'ok');
  assert.equal(proj.text('sub/new.txt'), 'made');
  assert.equal(await create('/mnt/h/top'), 'ok');
  assert.deepEqual(node.creates('proj'), [
    ['sub/new.txt', key],
    ['top', proj.keyOf('')],
  ]);

  proj.put('sub/kept', 'keep me');
  assert.equal(await create('/mnt/h/sub/kept'), 'EEXIST');
  proj.before('sub/raced', () => proj.put('sub/raced', 'keep me'));
  assert.equal(await create('/mnt/h/sub/raced'), 'EEXIST');
  assert.deepEqual(node.creates('proj').at(-1), ['sub/raced', key]);
  assert.equal(proj.text('sub/kept'), 'keep me');
  assert.equal(proj.text('sub/raced'), 'keep me');

  const before = opens(node).length;
  proj.before('sub/late', () => proj.replace('sub'));
  assert.equal(await create('/mnt/h/sub/late'), 'ESTALE');
  const late = opens(node).slice(before);
  assert.ok(late.length > 0);
  assert.deepEqual(
    late.filter((c) => c.path !== 'sub/late' || c.parent !== key),
    []
  );
  assert.deepEqual(proj.list('sub'), []);
  assert.deepEqual(proj.list('sub-old'), ['kept', 'new.txt', 'raced']);

  assert.equal(await create('/mnt/l/sub/new.txt'), 'EACCES');
  assert.deepEqual(legacy.list('sub'), []);
  assert.equal(await create('/mnt/l/top'), 'ok');
  assert.equal(await create('/mnt/l/sub/cone', { user: 'bob' }), 'ok');
  assert.deepEqual(node.creates('legacy'), [
    ['top', undefined],
    ['sub/cone', undefined],
  ]);
  assert.equal(proj.held() + legacy.held(), 0);
});

test('a grant carries checkedCreate only when the CLI’s HELLO says exactly true, each checked capability on its own, and a folder without it refuses a parent with ENOTSUP and creates by path as before (#3043)', async (t) => {
  const said = { yes: true, text: 'true', one: 1, object: {}, nothing: null, no: false };
  const { node, hosts } = await nodeWith(t, {
    ...Object.fromEntries(
      Object.entries(said).map(([name, checkedCreate]) => [name, { checkedCreate, ranges: true }])
    ),
    mkdirs: { checkedMkdir: true, checkedCreate: 'true' },
  });
  for (const name of Object.keys(said)) {
    const { grant, transport } = await node.grant(`node/${name}`);
    const expected = { ranges: true, ...(name === 'yes' ? { checkedCreate: true } : {}) };
    assert.deepEqual(grant.capabilities, expected, name);
    assert.deepEqual(transport.capabilities, expected, name);
    const key = hosts[name].keyOf('sub');
    assert.equal(await keyAt(transport, 'sub'), name === 'yes' ? key : undefined, name);
    if (name === 'yes') await transport.call('open', request('sub/x', key));
    else await refuses(transport, request('sub/x', key), 'ENOTSUP');
    await transport.call('open', request('sub/y'));
    await assert.rejects(transport.call('mkdir', { path: 'sub/d', parent: key }), {
      code: 'ENOTSUP',
    });
    await transport.call('mkdir', { path: 'sub/e' });
    assert.deepEqual(
      node.creates(name),
      [...(name === 'yes' ? [['sub/x', key]] : []), ['sub/y', undefined]],
      name
    );
  }

  const { grant, transport } = await node.grant('node/mkdirs');
  assert.deepEqual(grant.capabilities, { checkedMkdir: true });
  const key = await keyAt(transport, 'sub');
  await refuses(transport, request('sub/x', key), 'ENOTSUP');
  await transport.call('mkdir', { path: 'sub/d', parent: key });
  assert.deepEqual(node.creates('mkdirs'), []);
});

test('only the kernel’s checked create carries a parent to the CLI, owner included; any other open with one is ENOTSUP, a key not looked up on this grant for this parent is ESTALE, and neither is sent (#3043)', async (t) => {
  const { node, hosts } = await nodeWith(t, { proj: BOTH, other: BOTH });
  hosts.proj.make('a');
  const { transport } = await node.grant('node/proj');
  const { transport: again } = await node.grant('node/proj');
  const { transport: foreign } = await node.grant('node/other');
  const key = await keyAt(transport, 'sub');
  for (const more of [
    { write: false },
    { create: false },
    { exclusive: false },
    { truncate: true },
    { truncate: undefined },
    { exclusive: 1 },
    { ifMatch: 'etag' },
    { mount: 'other' },
  ])
    await refuses(transport, request('sub/x', key, more), 'ENOTSUP');
  await refuses(transport, { path: 'sub', parent: key }, 'ENOTSUP');

  await refuses(again, request('sub/x', key), 'ESTALE');
  await refuses(foreign, request('sub/x', key), 'ESTALE');
  for (const path of ['a/x', 'sub/deeper/x', 'x'])
    await refuses(transport, request(path, key), 'ESTALE');
  for (const parent of ['d999', 42, null])
    await refuses(transport, request('sub/x', parent), 'ESTALE');
  hosts.proj.replace('sub');
  const later = await keyAt(transport, 'sub');
  assert.notEqual(later, key);
  await refuses(transport, request('sub/x', key), 'ESTALE');
  assert.deepEqual(opens(node), []);

  const owner = { uid: 1000, gid: 1000, mode: 0o644 };
  const answer = await transport.call('open', request('sub/x', later, { owner }));
  assert.equal(answer.created, true);
  assert.deepEqual(opens(node), [
    { connection: 0, mount: 'proj', op: 'open', ...request('sub/x', later, { owner }) },
  ]);
});

test('a create carries the new file’s mode to the CLI unchanged, owner and parent included, and a checked create with any mode but an integer from 0 to 0o7777 is ENOTSUP and not sent', async (t) => {
  const { node } = await nodeWith(t, { proj: BOTH, plain: {} });
  const { transport } = await node.grant('node/proj');
  const { transport: plain } = await node.grant('node/plain');
  const parent = await keyAt(transport, 'sub');
  const owner = { uid: 1000, gid: 1000, mode: 0o644 };
  for (const mode of [
    '384',
    '0o600',
    '',
    -1,
    0.5,
    384.5,
    0o10000,
    NaN,
    Infinity,
    null,
    true,
    [384],
  ])
    await refuses(transport, request('sub/x', parent, { owner, mode }), 'ENOTSUP');
  assert.deepEqual(opens(node), []);

  const sent = [
    ...[{ mode: 0 }, { mode: 0o600 }, { mode: 0o7777 }, {}].map((more, n) => [
      transport,
      'proj',
      request(`sub/checked${n}`, parent, { owner, ...more }),
    ]),
    ...[{ mode: 0o600 }, {}].map((more, n) => [
      plain,
      'plain',
      request(`sub/plain${n}`, undefined, { owner, ...more }),
    ]),
  ];
  for (const [to, , body] of sent) assert.equal((await to.call('open', body)).created, true);
  assert.deepEqual(
    opens(node),
    sent.map(([, mount, body]) => ({ connection: 0, mount, op: 'open', ...body }))
  );
});

const asks = (t, port) => {
  let last = 0;
  const waiting = new Map();
  const heard = ({ data }) => waiting.get(data.id)?.(data);
  port.addEventListener('message', heard);
  port.start();
  t.after(() => port.removeEventListener('message', heard));
  return (name, body) =>
    new Promise((resolve, reject) => {
      last += 1;
      const late = () => reject(new Error(`no answer to ${name} ${JSON.stringify(body)} in 10 s`));
      const timer = setTimeout(late, 10_000);
      waiting.set(last, (reply) => {
        clearTimeout(timer);
        resolve(reply);
      });
      port.postMessage({ id: last, op: 'call', name, body });
    });
};

const WALKS = [
  ['stat', { path: 'sub' }],
  ['list', { path: 'sub' }],
  ['open', { path: 'sub/kept', write: false, create: false, exclusive: false, truncate: false }],
  ['open', request('sub/plain')],
  ['mkdir', { path: 'sub/d', mode: 0o755 }],
  ['setattr', { path: 'sub/kept', mode: 0o600 }],
  ['setattr', { path: 'sub/kept', size: 0 }],
  ['symlink', { path: 'sub/link', target: 'kept' }],
  ['readlink', { path: 'sub/link' }],
  ['rename', { from: 'sub/kept', to: 'sub/moved' }],
  ['unlink', { path: 'sub/moved' }],
  ['rmdir', { path: 'sub/d' }],
];

test('every call on a path takes nofollow to a CLI that offers it, checked creates and mkdirs included, and its ELOOP comes back as ELOOP; any other value, or a CLI without the offer, is ENOTSUP and nothing is sent', async (t) => {
  const { node, hosts } = await nodeWith(t, {
    proj: { ...BOTH, nofollow: true },
    old: BOTH,
    text: { ...BOTH, nofollow: 'true' },
  });
  for (const host of Object.values(hosts)) {
    host.put('sub/kept', 'keep me');
    for (const op of ['symlink', 'readlink', 'rename', 'unlink', 'rmdir'])
      host.ops[op] = () => ({});
  }
  const walksOn = async (name) => {
    const { grant, transport } = await node.grant(`node/${name}`);
    const parent = await keyAt(transport, 'sub');
    const walks = [
      ...WALKS,
      ['open', request('sub/checked', parent, { mode: 0o600 })],
      ['mkdir', { path: 'sub/checked-d', parent }],
    ];
    node.calls.length = 0;
    return { grant, walks, ask: asks(t, grant.port) };
  };

  const { grant, walks, ask } = await walksOn('proj');
  assert.equal(grant.capabilities.nofollow, true);
  for (const [op, body] of walks)
    for (const nofollow of [false, null, 1, 'true', 'always'])
      assert.equal((await ask(op, { ...body, nofollow })).error?.code, 'ENOTSUP', op);
  assert.deepEqual(node.calls, []);
  for (const [op, body] of walks)
    assert.equal((await ask(op, { ...body, nofollow: true })).error, undefined, op);
  assert.deepEqual(
    node.calls,
    walks.map(([op, body]) => ({ connection: 0, mount: 'proj', op, ...body, nofollow: true }))
  );

  for (const op of new Set(walks.map(([op]) => op)))
    hosts.proj.ops[op] = () => {
      throw Object.assign(new Error('ELOOP: is a symlink'), { code: 'ELOOP' });
    };
  for (const [op, body] of walks)
    assert.equal((await ask(op, { ...body, nofollow: true })).error?.code, 'ELOOP', op);

  for (const name of ['old', 'text']) {
    const { walks, ask } = await walksOn(name);
    for (const [op, body] of walks)
      assert.equal((await ask(op, { ...body, nofollow: true })).error?.code, 'ENOTSUP', op);
    assert.deepEqual(node.calls, [], name);
  }
});

test('a live folder update that takes away the folder or either checked capability retires both on every grant that had it, so no exclusive create or mkdir falls back to a path, while existing files stay writable (#3043)', async (t) => {
  const { node, hosts, mounts } = await nodeWith(t, {
    create: BOTH,
    mkdir: BOTH,
    gone: BOTH,
    steady: BOTH,
    mkdirs: { checkedMkdir: true },
    plain: {},
  });
  const { create, mount } = await kernelOn(t, node);
  await mount('node/create', '/mnt/h', CONE);
  assert.equal(await create('/mnt/h/sub/before'), 'ok');
  const grants = {};
  const keys = {};
  for (const { name } of mounts) {
    grants[name] = (await node.grant(`node/${name}`)).transport;
    keys[name] = await keyAt(grants[name], 'sub');
  }
  await node.update([
    { name: 'create', capabilities: { checkedMkdir: true, checkedCreate: 'true' } },
    { name: 'mkdir', capabilities: { checkedCreate: true } },
    ...mounts.slice(3),
  ]);
  const retired = ['create', 'mkdir', 'gone'];
  for (const back of [false, true]) {
    if (back) await node.update(mounts);
    for (const name of retired) {
      const transport = grants[name];
      assert.deepEqual(transport.capabilities, {}, name);
      assert.equal(await keyAt(transport, 'sub'), undefined, name);
      for (const parent of [keys[name], undefined]) {
        await refuses(transport, request('sub/x', parent), 'ENOTSUP');
        await assert.rejects(transport.call('mkdir', { path: 'sub/d', parent }), {
          code: 'ENOTSUP',
        });
      }
    }
  }
  assert.equal(await create('/mnt/h/sub/after'), 'ENOTSUP');
  assert.equal(await create('/mnt/h/sub/before', { exclusive: false }), 'ok');
  assert.deepEqual(hosts.create.list('sub'), ['before']);
  assert.deepEqual(hosts.mkdir.list('sub'), []);
  assert.deepEqual(hosts.gone.list('sub'), []);

  await grants.steady.call('open', request('sub/x', keys.steady));
  await grants.mkdirs.call('mkdir', { path: 'sub/d', parent: keys.mkdirs });
  await grants.mkdirs.call('open', request('sub/x'));
  await grants.plain.call('open', request('sub/x'));
  const { transport: fresh } = await node.grant('node/create');
  await fresh.call('open', request('sub/x', await keyAt(fresh, 'sub')));
  assert.deepEqual(
    ['steady', 'mkdirs', 'plain', 'create'].map((name) => node.creates(name).at(-1)),
    [
      ['sub/x', keys.steady],
      ['sub/x', undefined],
      ['sub/x', undefined],
      ['sub/x', hosts.create.keyOf('sub')],
    ]
  );
});
