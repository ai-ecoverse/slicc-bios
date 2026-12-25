import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createPackages } from '../../src/seed/packages.js';
import { memory } from './memory-root.mjs';

const NAME = 'slicc-py-datatools';
const RECEIPT = 'var/lib/slicc/optional/pydata/package.json';
const LOCK = 'opt/slicc/pydata/pnpm-lock.yaml';
const NUMBER = '2026.12.25';
const lockOf = (numpy) => `lockfileVersion: '9.0'\n\npackages:\n\n  'py-numpy@${numpy}':\n`;
const [FIRST, SECOND, THIRD] = ['2.5.5-1', '2.5.5-2', '2.5.6-1'].map(lockOf);
const ADDED = `${FIRST}\n  'py-mine@1.0.0':\n`;

function machine() {
  const files = {};
  const kernel = {
    broken: false,
    async run(argv) {
      const fails = kernel.broken && argv.includes('install');
      return { status: fails ? 1 : 0, stdout: '', stderr: fails ? 'no network' : '' };
    },
  };
  const slicc = async (lock, version = NUMBER) => {
    const project = {
      name: NAME,
      version,
      files: {
        'package.json': JSON.stringify({ name: NAME, version }),
        'pnpm-lock.yaml': lock,
        'pnpm-workspace.yaml': '',
      },
    };
    const entry = { id: 'pydata', label: 'Python data tools', kind: 'project', package: NAME };
    const packages = createPackages({
      catalog: {
        entries: [{ ...entry, requires: [], offered: version, project }],
        npm: { lookAll: async () => new Map(), insecure: () => null },
      },
      root: memory(files),
      kernel,
      ask: async () => true,
      emit: () => {},
    });
    await packages.refresh();
    const state = () => packages.list().find(({ id }) => id === 'pydata').state;
    return { state, act: (action) => packages.act('pydata', action) };
  };
  return { files, kernel, slicc };
}

async function installed(lock = FIRST, version = NUMBER) {
  const made = machine();
  const first = await made.slicc(lock, version);
  await first.act('install');
  assert.equal(first.state(), 'installed');
  return made;
}

test('a lockfile SLICC changed under the same number shows Update, and after Update the row stays up to date', async () => {
  const { files, slicc } = await installed();
  assert.equal((await slicc(FIRST)).state(), 'installed');
  const next = await slicc(SECOND);
  assert.equal(next.state(), 'outdated');
  await next.act('update');
  assert.equal(next.state(), 'installed');
  assert.equal(files[LOCK], SECOND);
  assert.equal((await slicc(SECOND)).state(), 'installed');
});

test('a new number over the same lockfile shows no Update, and neither does a SLICC with an older number', async () => {
  const { slicc } = await installed();
  assert.equal((await slicc(FIRST, '2027.1.2')).state(), 'installed');
  assert.equal((await slicc(SECOND, '2026.12.17')).state(), 'installed');
});

test('a project somebody changed on purpose shows no Update, whatever SLICC ships', async () => {
  const { files, slicc } = await installed();
  files[LOCK] = ADDED;
  for (const [lock, version] of [
    [FIRST, NUMBER],
    [SECOND, NUMBER],
    [THIRD, '2027.1.2'],
  ])
    assert.equal((await slicc(lock, version)).state(), 'installed', version);
  assert.equal(files[LOCK], ADDED);
});

test('an Update that failed is still offered after a reload, by the same SLICC, a newer one and the one before', async () => {
  const { kernel, slicc } = await installed();
  kernel.broken = true;
  const next = await slicc(SECOND);
  await assert.rejects(next.act('update'));
  kernel.broken = false;
  for (const lock of [SECOND, THIRD, FIRST])
    assert.equal((await slicc(lock)).state(), 'outdated', lock);
  const again = await slicc(THIRD);
  await again.act('update');
  assert.equal((await slicc(THIRD)).state(), 'installed');
});

test('a receipt from before SLICC kept the lockfile goes by its number, and once the lockfile matches, by the lockfile', async () => {
  const { files, slicc } = await installed();
  const { lock, ...old } = JSON.parse(files[RECEIPT]);
  assert.match(lock, /^[0-9a-f]{64}$/);
  files[RECEIPT] = JSON.stringify(old);
  assert.equal((await slicc(SECOND)).state(), 'installed');
  assert.equal((await slicc(SECOND, '2027.1.2')).state(), 'outdated');
  assert.deepEqual(JSON.parse(files[RECEIPT]), old);
  assert.equal((await slicc(FIRST)).state(), 'installed');
  assert.deepEqual(JSON.parse(files[RECEIPT]), { ...old, lock });
  assert.equal((await slicc(SECOND)).state(), 'outdated');
});

test('without a lockfile in the project’s folder the number decides', async () => {
  const { files, slicc } = await installed();
  delete files[LOCK];
  assert.equal((await slicc(SECOND)).state(), 'installed');
  assert.equal((await slicc(SECOND, '2027.1.2')).state(), 'outdated');
});
