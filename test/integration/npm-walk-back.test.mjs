import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { untested } from '../../src/seed/layer.js';
import {
  CACHE,
  createNpm,
  describe,
  offeredNow,
  readCache,
  withNpm,
  writeCache,
} from '../../src/seed/packages.js';
import {
  BASH,
  bundled,
  CDP_RELEASE,
  fakeNpm,
  GIT,
  gate,
  have,
  integrityOf,
  KERNEL,
  key,
  lockOf,
  OPTIONAL,
} from './npm-fixture.mjs';

function fakeRoot(files = {}) {
  const dir = (prefix) => ({
    getDirectoryHandle: async (name) => dir(`${prefix}${name}/`),
    getFileHandle: async (name, { create } = {}) => {
      const path = `${prefix}${name}`;
      if (!(path in files) && !create) throw new Error('NotFoundError');
      return {
        getFile: async () => ({ text: async () => files[path] }),
        createWritable: async () => ({
          write: async (data) => {
            files[path] = data;
          },
          close: async () => {},
        }),
      };
    },
  });
  return { root: dir(''), files };
}

test("a user's layer takes a catalog package the npm gate admits, with its pinned dependency, and nothing else the gate didn't check", async () => {
  const lock = (rows) =>
    `lockfileVersion: '9.0'\n\npackages:\n\n${rows.map(([one, integrity]) => `  '${one}':\n    resolution: {integrity: ${integrity}}\n`).join('\n')}`;
  const certs = async () => ({});
  const { npm } = gate([
    { ...GIT, dependencies: { [BASH.name]: '5.3.0-21' } },
    { ...BASH, version: '5.3.0-21' },
    { name: '@ai-ecoverse/wasm-tar', version: '1.35.0-9' },
  ]);
  const names = new Set([GIT.name]);
  const admit = (left, all) => npm.admitted(left, all, names);
  const user = lock([
    [key(GIT), integrityOf(key(GIT))],
    [`${BASH.name}@5.3.0-21`, integrityOf(`${BASH.name}@5.3.0-21`)],
    ['@ai-ecoverse/wasm-tar@1.35.0-9', integrityOf('@ai-ecoverse/wasm-tar@1.35.0-9')],
  ]);
  assert.deepEqual(await untested(user, lock([]), certs, admit), [
    '@ai-ecoverse/wasm-tar@1.35.0-9',
  ]);
  const forged = lock([[key(GIT), integrityOf('forged')]]);
  assert.deepEqual(await untested(forged, lock([]), certs, admit), [key(GIT)]);
});

test('homescoop’s exceptions deny an exact match from the base set or certs.json too', async () => {
  const numpy = { name: '@ai-ecoverse/py-numpy', version: '2.3.2-5' };
  const exact = new Map([[key(numpy), integrityOf(key(numpy))]]);
  const npm = createNpm({
    base: exact,
    sources: {},
    bundled,
    have,
    fetcher: fakeNpm([]).fetcher,
  });
  assert.deepEqual(await npm.gate(lockOf(key(numpy)), key(numpy)), {
    why: 'py-numpy 2.3.2-5 was withdrawn (https://github.com/ai-ecoverse/homescoop/issues/826)',
  });
});

test('when latest fails the gate, the listing offers the newest older version that passes, checking at most five, and names latest’s blocker', async () => {
  const cdp = { name: '@ai-ecoverse/slicc-cdp', provenance: false };
  const built = {
    repository: 'ai-ecoverse/slicc-cdp',
    path: '.github/workflows/publish-sliccy-browser.yml',
  };
  const browser = (version, dep, extra = {}) => ({
    name: '@ai-ecoverse/sliccy-browser',
    version,
    dependencies: { [cdp.name]: dep },
    built,
    ...extra,
  });
  const entry = { id: 'jsh-browser', label: 'Browser', package: '@ai-ecoverse/sliccy-browser' };
  const releases = [
    { ...cdp, version: '1.30.10', provenance: undefined, built: CDP_RELEASE },
    { ...cdp, version: '1.30.13' },
    browser('0.1.28', '1.30.10'),
    browser('0.1.29', '1.30.10'),
    browser('0.1.30', '1.30.13'),
  ];
  const tags = { tags: { [cdp.name]: { certified: '1.30.13' } } };
  const found = (await gate(releases, tags).npm.lookAll([entry], new Map())).get(entry.package);
  assert.equal(found.version, '0.1.29');
  assert.equal(found.withheld, undefined);
  assert.deepEqual(found.newer, {
    version: '0.1.30',
    reason: 'npm has no record of where its slicc-cdp 1.30.13 was built',
  });
  const blocked = [
    { ...cdp, version: '1.30.13' },
    browser('0.1.23', '1.30.10'),
    ...['0.1.24', '0.1.25', '0.1.26', '0.1.27', '0.1.28'].map((v) => browser(v, '1.30.13')),
    browser('0.1.29', '1.30.13', { deprecated: 'oops' }),
    browser('0.1.30', '1.30.13'),
    { ...cdp, version: '1.30.10' },
  ];
  const none = (await gate(blocked, tags).npm.lookAll([entry], new Map())).get(entry.package);
  assert.equal(none.version, '0.1.30');
  assert.equal(none.withheld, 'npm has no record of where its slicc-cdp 1.30.13 was built');
  assert.equal(none.newer, undefined, '0.1.23 is past the five it checks');
});

test('when the six newest releases need a newer kernel, by engines or by peer, the walk-back skips them unjudged and offers the newest that fits and passes the gate (#972)', async () => {
  const jsh = '@ai-ecoverse/slicc-jsh';
  const built = { repository: 'ai-ecoverse/slicc-jsh', path: '.github/workflows/ci.yml' };
  const release = (version, extra = {}) => ({ name: jsh, version, built, ...extra });
  const ahead = { engines: { 'slicc-kernel': '>=1.200.0' } };
  const peered = { peerDependencies: { [KERNEL]: '>=1.200.0' } };
  const fitting = { engines: { 'slicc-kernel': '>=1.120.0' } };
  const entry = { id: 'node', label: 'Node.js (jsh)', package: jsh };
  const sources = {
    [jsh]: { repo: 'ai-ecoverse/slicc-jsh', workflow: '.github/workflows/ci.yml' },
  };
  const releases = (seventh) => [
    release('0.49.0', fitting),
    release('0.50.0', seventh),
    release('0.51.0', ahead),
    release('0.52.0', peered),
    release('0.53.0', ahead),
    release('0.54.0', ahead),
    release('0.55.0', peered),
    release('0.56.0', ahead),
  ];
  const listed = async (seventh) => {
    const npm = gate(releases(seventh), { sources });
    const found = (await npm.npm.lookAll([entry], new Map())).get(jsh);
    const judged = npm.asked
      .map(({ url }) => decodeURIComponent(url))
      .filter((url) => url.includes('/npm/v1/attestations/'))
      .map((url) => url.split('@').pop());
    return { found, judged };
  };
  const { found, judged } = await listed(fitting);
  assert.equal(found.version, '0.50.0');
  assert.equal(found.withheld, undefined);
  assert.deepEqual(found.newer, {
    version: '0.56.0',
    reason: 'needs slicc-kernel 1.200.0 or newer',
  });
  assert.deepEqual(
    judged,
    ['0.56.0', '0.50.0'],
    'latest is judged, then of the older releases only the one that fits'
  );
  const unproven = await listed({ ...fitting, provenance: false });
  assert.equal(unproven.found.version, '0.49.0', 'the walk-back still runs the full gate');
});

test('in Your packages, a certs.json exact match that homescoop’s bundled or live exceptions deny is untested too', async () => {
  const numpy = { name: '@ai-ecoverse/py-numpy', version: '2.3.2-5' };
  const lock = (rows) =>
    `lockfileVersion: '9.0'\n\npackages:\n\n${rows.map(([one, integrity]) => `  '${one}':\n    resolution: {integrity: ${integrity}}\n`).join('\n')}`;
  const certs = async () => ({
    [key(numpy)]: { integrity: integrityOf(key(numpy)) },
    [key(BASH)]: { integrity: integrityOf(key(BASH)) },
  });
  const { npm } = gate([]);
  const user = lock([
    [key(numpy), integrityOf(key(numpy))],
    [key(BASH), integrityOf(key(BASH))],
  ]);
  const none = async () => new Set();
  const rule = (keys, all) => npm.denied(keys, all);
  assert.deepEqual(await untested(user, lock([]), certs, none, rule), [key(numpy)]);
  const live = {
    schema: 1,
    entries: [{ package: BASH.name, versions: [BASH.version], verdict: 'fail', issue: 'x#1' }],
  };
  const withdrawn = gate([], { live }).npm;
  assert.deepEqual(
    await untested(user, lock([]), certs, none, (keys, all) => withdrawn.denied(keys, all)),
    [key(numpy), key(BASH)],
    'a historic certs.json build that homescoop’s live file withdraws is refused'
  );
  const failing = async () => {
    throw new Error('no catalog');
  };
  assert.deepEqual(
    await untested(user, lock([]), certs, none, failing),
    [key(numpy), key(BASH)],
    'exceptions it can’t read refuse, never pass'
  );
});

test('in Your packages, a certs.json exact match npm marks deprecated, such as wasi-slicc 1.41.0, is untested too, and so is one npm can’t answer for', async () => {
  const old = { name: '@ai-ecoverse/wasi-slicc', version: '1.41.0', deprecated: 'superseded' };
  const fine = { name: '@ai-ecoverse/wasi-slicc', version: '1.44.7' };
  const gone = { name: '@ai-ecoverse/wasi-slicc', version: '1.44.8' };
  const lock = (rows) =>
    `lockfileVersion: '9.0'\n\npackages:\n\n${rows.map(([one, integrity]) => `  '${one}':\n    resolution: {integrity: ${integrity}}\n`).join('\n')}`;
  const certs = async () =>
    Object.fromEntries(
      [old, fine, gone].map((one) => [key(one), { integrity: integrityOf(key(one)) }])
    );
  const catalog = JSON.parse(await readFile(new URL('catalog.json', OPTIONAL), 'utf8'));
  const { npm } = gate([old, fine], { sources: { [old.name]: catalog[old.name].source } });
  const user = lock([old, fine, gone].map((one) => [key(one), integrityOf(key(one))]));
  const none = async () => new Set();
  assert.deepEqual(
    await untested(user, lock([]), certs, none, (keys, all) => npm.denied(keys, all)),
    [key(old), key(gone)]
  );
});

test('the OPFS cache keeps only what the rows show: a provenance verdict planted there is never read, and none is written', async () => {
  const planted = {
    schema: 1,
    entries: { [GIT.name]: { version: GIT.version, description: 'Git' } },
    verdicts: { [`${key(GIT)} ${integrityOf(key(GIT))}`]: null },
  };
  const { root, files } = fakeRoot({ [CACHE]: JSON.stringify(planted) });
  const read = await readCache(root);
  assert.deepEqual([...read], [[GIT.name, { version: GIT.version, description: 'Git' }]]);
  await writeCache(root, read);
  assert.deepEqual(Object.keys(JSON.parse(files[CACHE])), ['schema', 'entries']);
  const { npm } = gate([{ ...GIT, provenance: false }]);
  const found = await npm.lookAll([{ id: 'git', label: 'git', package: GIT.name }], new Map());
  assert.equal(found.get(GIT.name).withheld, 'npm has no record of where it was built');
});

test('an exception’s requires reads the kernel seven ships, never certs.json’s history', async () => {
  const bash = { name: BASH.name, version: '5.3.0-20' };
  const kernelAt = (version) => `${KERNEL}@${version}`;
  const shipped = new Map([[kernelAt('1.131.0'), integrityOf(kernelAt('1.131.0'))]]);
  const exact = new Map([...shipped, [kernelAt('1.53.3'), integrityOf(kernelAt('1.53.3'))]]);
  const { fetcher } = fakeNpm([bash]);
  const npm = createNpm({ base: exact, shipped, sources: {}, bundled, have, fetcher });
  assert.equal(await npm.gate(lockOf(key(bash)), key(bash)), null);
  const old = new Map([[kernelAt('1.129.0'), integrityOf(kernelAt('1.129.0'))]]);
  const behind = createNpm({ base: old, shipped: old, sources: {}, bundled, have, fetcher });
  assert.match(
    (await behind.gate(lockOf(key(bash)), key(bash))).why,
    /needs slicc-kernel 1\.130\.2/
  );
});

test('Install and Update take the version npm offers now, never the cached one, so a planted cache can’t pick another ABI or an older release', async () => {
  const name = '@ai-ecoverse/wasix-python';
  const releases = ['3.15.0-2', '3.15.0-3', '3.16.0-1'].map((version) => ({
    name,
    version,
    slicc: { python: { abi: `cp${version.split('.').slice(0, 2).join('')}` } },
  }));
  const { npm } = gate(releases);
  const listed = {
    id: 'python',
    label: 'Python',
    package: name,
    requires: [],
    range: '3.15.0',
    abi: 'cp315',
  };
  const planted = withNpm(listed, { version: '3.16.0-1', description: 'x', commands: [] });
  assert.equal(planted.offered, '3.16.0-1');
  const live = await offeredNow(npm, planted);
  assert.equal(live.offered, '3.15.0-3');
  const down = { ...npm, offer: async () => Promise.reject(new Error('offline')) };
  await assert.rejects(offeredNow(down, planted), (error) =>
    /Couldn't reach npm for Python's version/.test(error.plain)
  );
});

test('the walk-back skips an older version with no valid integrity and still offers the next one that passes', async () => {
  const name = '@ai-ecoverse/wasm-xxd';
  const { npm } = gate([
    { name, version: '9.2.1192-1' },
    { name, version: '9.2.1192-2', served: 'md5-broken' },
    { name, version: '9.2.1192-3', provenance: false },
  ]);
  const found = await npm.lookAll([{ id: 'xxd', label: 'xxd', package: name }], new Map());
  assert.equal(found.get(name).version, '9.2.1192-1');
  assert.deepEqual(found.get(name).newer, {
    version: '9.2.1192-3',
    reason: 'npm has no record of where it was built',
  });
});

test('a row installed at the latest the gate withholds, with no older release that passes, stays installed with its actions and says why that release isn’t offered (#2515)', async () => {
  const name = '@ai-ecoverse/wasm-xxd';
  const entry = { id: 'xxd', label: 'xxd', package: name, requires: [] };
  const why = 'npm has no record of where it was built';
  const { npm } = gate([
    { name, version: '9.2.1192-2', provenance: false },
    { name, version: '9.2.1192-3', provenance: false },
  ]);
  const info = (await npm.lookAll([entry], new Map())).get(name);
  assert.deepEqual([info.version, info.withheld, info.newer], ['9.2.1192-3', why, undefined]);
  const row = (panel, installs) => {
    const found = describe(withNpm(entry, info), panel, undefined, installs);
    const { state, version, offered, withheld, newer, actions } = found;
    return { state, version, offered, withheld, newer, actions };
  };
  const shown = {
    state: 'installed',
    version: '9.2.1192-3',
    offered: '9.2.1192-3',
    withheld: why,
    newer: undefined,
  };
  const panel = { version: '9.2.1192-3', where: '/usr/local/share/pnpm', manager: 'panel' };
  assert.deepEqual(row('9.2.1192-3', [panel]), { ...shown, actions: ['remove'] });
  const cone = {
    version: '9.2.1192-3',
    where: '/home/cone/.local/share/pnpm',
    user: 'cone',
    manager: 'pnpm',
  };
  assert.deepEqual(
    row(null, [cone]),
    { ...shown, actions: [] },
    'a user’s own copy gets no action'
  );
});
