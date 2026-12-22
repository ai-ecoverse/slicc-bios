import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createNotices } from '../../src/seed/notices.js';
import {
  CACHE,
  createPackages,
  exceptionsOf,
  LISTING,
  LIVE_EXCEPTIONS,
} from '../../src/seed/packages.js';
import { memory } from './memory-fixture.mjs';
import { bundled, gate, integrityOf, key, lockOf, REGISTRY } from './npm-fixture.mjs';

const GIT = '@ai-ecoverse/wasm-git';
const GH = '@ai-ecoverse/wasi-gh';
const ISSUE = 'https://github.com/ai-ecoverse/homescoop/issues/2800';
const WHY =
  "cloning a malicious repository can run its code (CVE-2026-111760). Update it before you clone anything you don't trust.";
const PANEL = 'usr/local/share/pnpm';
const homeOf = (user) => (user ? `home/${user}/.local/share/pnpm` : PANEL);
const git = (version, extra = {}) => ({ name: GIT, version, ...extra });
const entry = { id: 'git', label: 'git', package: GIT, requires: [] };
const gh = { id: 'gh', label: 'GitHub CLI', package: GH, requires: [] };

test('every git before 2.55.1 is refused with homescoop#2800, whatever its build number, and 2.55.1-1 passes', async () => {
  const old = ['2.54.0-1', '2.55.0-1', '2.55.0-14', '2.55.0-23', '2.55.0-99', '2.55.0'];
  const { npm } = gate([...old, '2.55.1-1', '2.55.1-2', '2.56.1-1'].map((one) => git(one)));
  for (const version of old) {
    const it = key(git(version));
    assert.deepEqual(
      await npm.gate(lockOf(it), it),
      { why: `wasm-git ${version} has a known security problem (${ISSUE})` },
      version
    );
  }
  for (const version of ['2.55.1-1', '2.55.1-2', '2.56.1-1']) {
    const it = key(git(version));
    assert.equal(await npm.gate(lockOf(it), it), null, version);
  }
});

test('the listing offers git 2.55.1-1, and offers no git at all, never an older one, when 2.55.1-1 fails its checks', async () => {
  const listed = async (fixed) => {
    const { npm } = gate([git('2.55.0-22'), git('2.55.0-23'), git('2.55.1-1', fixed)]);
    return (await npm.lookAll([entry], new Map())).get(GIT);
  };
  const good = await listed({});
  assert.deepEqual([good.version, good.withheld, good.newer], ['2.55.1-1', undefined, undefined]);
  const bad = await listed({ provenance: false });
  assert.deepEqual(
    [bad.version, bad.withheld, bad.newer],
    ['2.55.1-1', 'npm has no record of where it was built', undefined]
  );
  const pulled = gate([git('2.55.0-22'), git('2.55.0-23')]).npm;
  assert.equal(
    (await pulled.lookAll([entry], new Map())).get(GIT).withheld,
    `wasm-git 2.55.0-23 has a known security problem (${ISSUE})`
  );
});

test('only git’s withdrawal is marked as a security problem, and a mark on anything but a refusal makes the file invalid', () => {
  assert.deepEqual(
    exceptionsOf(bundled)
      .filter(({ security }) => security)
      .map(({ package: name, range, issue, security }) => [name, range, issue, security]),
    [[GIT, '<2.55.1-0', ISSUE, WHY]]
  );
  const rule = { package: GIT, versions: ['1.0.0'], verdict: 'fail' };
  const file = (extra) => ({ schema: 1, entries: [{ ...rule, ...extra }] });
  assert.equal(exceptionsOf(file({ security: 'why' })).length, 1);
  assert.equal(exceptionsOf(file({ security: true })), null);
  assert.equal(
    exceptionsOf(file({ security: 'why', verdict: 'requires', requires: { [GH]: '1.0.0' } })),
    null
  );
});

function add(files, name, version, user) {
  const at = `${homeOf(user)}/global/v11/${name.split('/').pop()}`;
  const it = `${name}@${version}`;
  files[`${at}/package.json`] = JSON.stringify({ dependencies: { [name]: version } });
  files[`${at}/pnpm-lock.yaml`] =
    `lockfileVersion: '9.0'\n\npackages:\n\n  '${it}':\n    resolution: {integrity: ${integrityOf(it)}}\n`;
  files[`${at}/node_modules/${name}/package.json`] = JSON.stringify({ name, version });
}

function storage() {
  const kept = new Map();
  return { getItem: (id) => kept.get(id) ?? null, setItem: (id, value) => kept.set(id, value) };
}

function bench(installed, { releases, failing, files = {} } = {}) {
  files['etc/passwd'] = ['root:x:0:0', 'cone:x:1000:1000', 'ada:x:1001:1001']
    .map(
      (one) => `${one}::/${one.startsWith('root') ? 'root' : `home/${one.split(':')[0]}`}:/bin/bash`
    )
    .join('\n');
  for (const [name, version, user] of installed) add(files, name, version, user);
  const pnpm = [];
  const kernel = {
    users: { mode: 'enforce' },
    async run(argv, { user } = {}) {
      if (argv[0] !== 'pnpm') return { status: 0, stderr: '' };
      const spec = argv[3];
      pnpm.push(`${user ?? 'root'}: ${argv.slice(0, 4).join(' ')}`);
      const at = spec.lastIndexOf('@');
      add(files, spec.slice(0, at), spec.slice(at + 1), user);
      return { status: 0, stderr: '' };
    },
  };
  const npm = gate(releases ?? [git('2.55.0-23'), git('2.55.1-1')], { failing }).npm;
  const kept = storage();
  const start = () => {
    const notices = createNotices({ storage: kept });
    const packages = createPackages({
      catalog: { entries: [entry, gh], retired: [], npm },
      root: memory(files),
      kernel,
      global: `${PANEL}/global/v11`,
      ask: async () => true,
      emit: () => {},
      notify: (notice) => notices.show(notice, () => {}),
      unnotify: (id) => notices.remove(id),
    });
    const row = (id = 'git') => packages.list().find((one) => one.id === id);
    return { notices, packages, row };
  };
  return { files, pnpm, start };
}

const said = (body) => ({
  id: `security:${GIT}`,
  tone: 'warning',
  title: 'Update git',
  body,
  actions: [{ id: 'show-updates', label: 'Open Install / Update' }],
  session: true,
});

test('with git 2.55.0-23 installed, seven says so once per start and on the row, updates nothing by itself, and stops after the update', async () => {
  const { pnpm, start } = bench([[GIT, '2.55.0-23']]);
  const line = `git 2.55.0-23 has a known security problem: ${WHY}`;
  const first = start();
  await first.packages.refresh();
  assert.deepEqual(first.notices.list(), [said(line)]);
  const { state, version, offered, actions, warnings } = first.row();
  assert.deepEqual(
    { state, version, offered, actions, warnings },
    {
      state: 'outdated',
      version: '2.55.0-23',
      offered: '2.55.1-1',
      actions: ['update', 'remove'],
      warnings: [line],
    }
  );
  first.notices.dismiss(`security:${GIT}`);
  await first.packages.refresh();
  await first.packages.act('git', 'refresh');
  assert.deepEqual(first.notices.list(), [], 'dismissed until seven starts again');
  assert.deepEqual(first.row().warnings, [line], 'the row still says it');

  const second = start();
  await second.packages.refresh();
  assert.deepEqual(second.notices.list(), [said(line)]);
  assert.deepEqual(pnpm, [], 'nothing is updated without a click');
  await second.packages.act('git', 'update');
  assert.deepEqual(pnpm, [`root: pnpm add -g ${GIT}@2.55.1-1`]);
  assert.deepEqual(second.notices.list(), []);
  assert.deepEqual(
    [second.row().state, second.row().version, second.row().warnings],
    ['installed', '2.55.1-1', undefined]
  );
});

test('git 2.55.1-1 and builds withdrawn for other reasons bring no notice and no warning', async () => {
  const { start } = bench([
    [GIT, '2.55.1-1'],
    [GH, '2.102.0-1'],
    [GH, '2.102.0-1', 'cone'],
  ]);
  const { notices, packages, row } = start();
  await packages.refresh();
  assert.deepEqual(notices.list(), []);
  assert.deepEqual(
    [row().version, row().warnings, row('gh').version, row('gh').warnings],
    ['2.55.1-1', undefined, '2.102.0-1', undefined]
  );
});

test('a copy a cone or another user installed with pnpm counts too, next to a safe panel copy as well, and one Update replaces every unsafe copy and only those', async () => {
  const cone = bench([
    [GIT, '2.55.1-1'],
    [GIT, '2.55.0-23', 'cone'],
    [GIT, '2.55.1-1', 'ada'],
  ]);
  const one = cone.start();
  await one.packages.refresh();
  const line = `git 2.55.0-23 for cone has a known security problem: ${WHY}`;
  assert.deepEqual(one.notices.list(), [said(line)]);
  assert.deepEqual(
    [one.row().state, one.row().actions, one.row().warnings],
    ['outdated', ['update', 'remove'], [line]]
  );
  await one.packages.act('git', 'update');
  assert.deepEqual(cone.pnpm, [`cone: pnpm add -g ${GIT}@2.55.1-1`]);
  assert.deepEqual([one.notices.list(), one.row().state], [[], 'installed']);

  const both = bench([
    [GIT, '2.55.0-23'],
    [GIT, '2.55.0-22', 'cone'],
  ]);
  const two = both.start();
  await two.packages.refresh();
  assert.equal(
    two.notices.list()[0].body,
    `git 2.55.0-23 and 2.55.0-22 for cone have a known security problem: ${WHY}`
  );
  await two.packages.act('git', 'update');
  assert.deepEqual(both.pnpm, [
    `root: pnpm add -g ${GIT}@2.55.1-1`,
    `cone: pnpm add -g ${GIT}@2.55.1-1`,
  ]);
  assert.deepEqual(two.notices.list(), []);

  const users = bench([
    [GIT, '2.55.1-1', 'cone'],
    [GIT, '2.55.0-23', 'ada'],
  ]);
  const three = users.start();
  await three.packages.refresh();
  assert.deepEqual([three.row().state, three.row().actions], ['outdated', ['update']]);
  await three.packages.act('git', 'update');
  assert.deepEqual(users.pnpm, [`ada: pnpm add -g ${GIT}@2.55.1-1`]);
  assert.deepEqual(three.notices.list(), []);
});

test('while the fixed git fails its checks, the notice stays, the row says why it isn’t offered, and Update isn’t', async () => {
  const { pnpm, start } = bench([[GIT, '2.55.0-23']], {
    releases: [git('2.55.0-23'), git('2.55.1-1', { provenance: false })],
  });
  const { notices, packages, row } = start();
  await packages.refresh();
  assert.equal(notices.list().length, 1);
  assert.deepEqual(
    [row().state, row().actions, row().newer],
    [
      'installed',
      ['remove'],
      { version: '2.55.1-1', reason: 'npm has no record of where it was built' },
    ]
  );
  await assert.rejects(packages.act('git', 'update'), /no record of where it was built/);
  assert.deepEqual(pnpm, []);
});

test('with npm out of reach, seven doesn’t offer the git 2.55.0-23 an earlier start found, on the row or in optional.json', async () => {
  const cached = { version: '2.55.0-23', description: 'Git', commands: ['git'] };
  const files = { [CACHE]: JSON.stringify({ schema: 1, entries: { [GIT]: cached } }) };
  const { start } = bench([], {
    files,
    failing: new Set([`${REGISTRY}${GIT}/latest`, `${REGISTRY}${GH}/latest`, LIVE_EXCEPTIONS]),
  });
  const { packages, row } = start();
  await packages.refresh();
  assert.deepEqual([row().offered, row().actions], [null, ['retry']]);
  const listed = JSON.parse(files[LISTING]).find(({ id }) => id === 'git');
  assert.equal(listed.version, undefined);
});
