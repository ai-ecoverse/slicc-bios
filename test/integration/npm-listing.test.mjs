import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  describe,
  look,
  MISMATCH,
  refusal,
  registry,
  TIMEOUT,
  withNpm,
} from '../../src/seed/packages.js';
import { base, fakeNpm, GIT, gate, have, integrityOf, key, REGISTRY } from './npm-fixture.mjs';

test('the listing takes the version, description, commands without helpers and the unpacked size from npm’s latest, and withholds a release whose exact dependency isn’t certified', async () => {
  const commands = {
    git: {},
    scalar: {},
    'git-shell': {},
    'git-upload-pack': { helper: true },
    '../evil': {},
  };
  const cdp = { name: '@ai-ecoverse/slicc-cdp', version: '1.30.13', provenance: false };
  const browser = {
    name: '@ai-ecoverse/sliccy-browser',
    version: '0.1.30',
    dependencies: { [cdp.name]: cdp.version },
    built: {
      repository: 'ai-ecoverse/slicc-cdp',
      path: '.github/workflows/publish-sliccy-browser.yml',
    },
  };
  const { npm, fetcher } = gate(
    [
      { ...GIT, version: '2.55.0-17' },
      { ...GIT, commands, description: 'Git for slicc', size: 55748565 },
      cdp,
      browser,
    ],
    { tags: { [cdp.name]: { certified: '1.30.13' } } }
  );
  const entries = [
    { id: 'git', label: 'git', package: GIT.name, helpers: ['git-shell'] },
    { id: 'jsh-browser', label: 'Browser', package: browser.name },
    { id: 'gone', label: 'Gone', package: '@ai-ecoverse/wasm-gone' },
  ];
  const found = await npm.lookAll(entries, new Map());
  assert.deepEqual(found.get(GIT.name), {
    version: '2.55.0-18',
    integrity: integrityOf(key(GIT)),
    description: 'Git for slicc',
    commands: ['git', 'scalar'],
    size: 55748565,
  });
  assert.equal(found.get(browser.name).version, '0.1.30');
  assert.equal(
    found.get(browser.name).withheld,
    'npm has no record of where its slicc-cdp 1.30.13 was built'
  );
  assert.equal(found.get('@ai-ecoverse/wasm-gone'), null, 'a failed row is null, the rest load');
  assert.ok(fetcher, 'the fake answered');
});

test('a ranged entry offers the highest version whose X.Y.Z is in range, -N builds included, never a deprecated one or a newer Python, and withholds one built for another ABI', async () => {
  const name = '@ai-ecoverse/wasix-python';
  const releases = [
    ['3.14.2-29'],
    ['3.15.0-1'],
    ['3.15.0-2'],
    ['3.15.0-3'],
    ['3.15.0-4', { deprecated: 'broken' }],
    ['3.15.1-1'],
    ['3.16.0-1'],
  ].map(([version, extra]) => ({
    name,
    version,
    slicc: { python: { abi: `cp${version.split('.').slice(0, 2).join('')}` } },
    ...extra,
  }));
  const { npm, asked } = gate(releases);
  const entry = { id: 'python', label: 'Python', package: name, range: '3.15.0', abi: 'cp315' };
  const found = await npm.lookAll([entry], new Map());
  assert.equal(found.get(name).version, '3.15.0-3');
  assert.equal(found.get(name).withheld, undefined);
  assert.ok(
    asked.some(({ url, accept }) => url === `${REGISTRY}${name}` && /install-v1/.test(accept)),
    'the abbreviated packument'
  );
  const wide = await npm.lookAll([{ ...entry, range: '~3.15.0' }], new Map());
  assert.equal(wide.get(name).version, '3.15.1-1');
  const other = await npm.lookAll([{ ...entry, abi: 'cp316' }], new Map());
  assert.equal(other.get(name).withheld, "wasix-python 3.15.0-3 isn't built for cp316");
  const none = await npm.lookAll([{ ...entry, range: '3.17.0' }], new Map());
  assert.deepEqual(none.get(name), { version: null, withheld: 'npm has no Python in 3.17.0' });
});

test('every npm request has a timeout, and a passing provenance verdict is remembered for the listing but never a refusal', async () => {
  const seen = [];
  const { fetcher } = fakeNpm([GIT]);
  const timed = (url, init) => {
    seen.push(init.signal);
    return fetcher(url, init);
  };
  const ctx = {
    npm: registry(timed),
    base,
    sources: {},
    have,
    exceptions: [],
    verdicts: new Map(),
  };
  await look({ id: 'git', label: 'git', package: GIT.name }, ctx);
  assert.ok(seen.length >= 2 && seen.every((signal) => signal instanceof AbortSignal));
  assert.ok(TIMEOUT <= 30000);
  assert.deepEqual([...ctx.verdicts], [[`${key(GIT)} ${integrityOf(key(GIT))}`, null]]);
  const before = seen.length;
  await look({ id: 'git', label: 'git', package: GIT.name }, { ...ctx, npm: registry(timed) });
  assert.equal(seen.length, before + 1, 'only the latest doc again, no attestation');
  const refused = { ...ctx, npm: registry(fakeNpm([{ ...GIT, provenance: false }]).fetcher) };
  refused.verdicts = new Map();
  await look({ id: 'git', label: 'git', package: GIT.name }, refused);
  assert.deepEqual([...refused.verdicts], []);
});

test('a row with no npm data offers nothing to install: checking, then unreachable with Retry; a withheld row says why; npm data marks the size unpacked', () => {
  const entry = { id: 'git', label: 'git', package: GIT.name, requires: [], notes: ['A caveat.'] };
  const checking = describe(withNpm(entry, undefined, 'checking'), null, undefined);
  assert.deepEqual(
    [checking.state, checking.registry, checking.offered, checking.description, checking.actions],
    ['available', 'checking', null, '', []]
  );
  assert.deepEqual(checking.notes, ['A caveat.']);
  const down = describe(withNpm(entry, undefined, 'unreachable'), null, undefined);
  assert.deepEqual([down.registry, down.actions], ['unreachable', ['retry']]);
  const installed = describe(withNpm(entry, undefined, 'unreachable'), '2.55.0-1', undefined);
  assert.deepEqual([installed.state, installed.actions], ['installed', ['remove']]);
  const info = { version: '2.55.0-18', description: 'Git', commands: ['git'], size: 5 };
  const offered = describe(withNpm(entry, info), null, undefined);
  assert.deepEqual(
    [offered.offered, offered.size, offered.unpacked, offered.registry, offered.actions],
    ['2.55.0-18', 5, true, undefined, ['install']]
  );
  const outdated = describe(withNpm(entry, info), '2.55.0-1', undefined);
  assert.deepEqual([outdated.state, outdated.actions], ['outdated', ['update', 'remove']]);
  const newer = describe(withNpm(entry, info), '2.56.0-1', undefined);
  assert.deepEqual([newer.state, newer.actions], ['installed', ['remove']], 'never a downgrade');
  const why = 'needs slicc-kernel 1.200.0 or newer';
  const withheld = describe(withNpm(entry, { ...info, withheld: why }), '2.55.0-1', undefined);
  assert.deepEqual(
    [withheld.state, withheld.offered, withheld.withheld, withheld.newer, withheld.actions],
    ['installed', '2.55.0-1', undefined, { version: '2.55.0-18', reason: why }, ['remove']],
    'an installed row names the newer version it can’t take, and is never withheld'
  );
  const ahead = describe(withNpm(entry, { ...info, withheld: why }), '2.56.0-1', undefined);
  assert.deepEqual(
    [ahead.offered, ahead.newer, ahead.withheld],
    ['2.56.0-1', undefined, undefined]
  );
  const fresh = describe(withNpm(entry, { ...info, withheld: why }), null, undefined);
  assert.deepEqual(
    [fresh.state, fresh.offered, fresh.withheld, fresh.actions],
    ['available', null, why, []]
  );
  const fallback = { ...info, version: '2.55.0-17', newer: { version: '2.55.0-18', reason: why } };
  const older = describe(withNpm(entry, fallback), null, undefined);
  assert.deepEqual(
    [older.offered, older.newer, older.actions],
    ['2.55.0-17', fallback.newer, ['install']]
  );
});

test('a refusal reads “Not offered: …”, drift keeps MISMATCH, and an update keeps the version it had', () => {
  assert.equal(refusal({ why: 'x', drift: true }, 'git', null), MISMATCH);
  assert.equal(
    refusal({ why: 'x', drift: true }, 'git', '2.55.0-1'),
    "This version doesn't match the tested build, so git 2.55.0-1 stays. Retry later."
  );
  assert.equal(
    refusal({ why: 'npm has no record of where it was built' }, 'git', null),
    'Not offered: npm has no record of where it was built.'
  );
  assert.equal(
    refusal({ why: 'needs slicc-kernel 1.200.0 or newer' }, 'git', '2.55.0-1'),
    'Not offered: needs slicc-kernel 1.200.0 or newer. git 2.55.0-1 stays.'
  );
});
