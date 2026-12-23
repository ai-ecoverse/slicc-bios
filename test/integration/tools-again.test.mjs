import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { AGAIN, createTools, loadTools } from '../../src/seed/tools.js';
import { memory } from './memory-root.mjs';
import { gate, integrityOf } from './npm-fixture.mjs';

const HOME = 'opt/slicc/tools';
const PENDING = 'opt/slicc/pending';
const SHIMS = `${PENDING}/node_modules/slicc-pending-tools`;
const REGISTRY = 'https://registry.npmjs.org/';
const AWK = '@ai-ecoverse/wasm-gawk';
const RG = '@ai-ecoverse/wasi-ripgrep';
const awk = (version, extra = {}) => ({
  name: AWK,
  version,
  commands: { awk: {}, gawk: {} },
  ...extra,
});
const OLD = awk('5.4.2-1');
const NEW = awk('5.4.2-2');
const RIPGREP = { name: RG, version: '16.0.0-2', commands: { rg: {} } };
const ENTRIES = [
  { id: 'rg', label: 'ripgrep', package: RG, first: true, commands: ['rg'], requires: [] },
  { id: 'awk', label: 'gawk', package: AWK, first: false, commands: ['awk', 'gawk'], requires: [] },
];
const LATEST = `${REGISTRY}${AWK}/latest`;
const attestation = ({ version }) =>
  `${REGISTRY}-/npm/v1/attestations/${AWK.replace('/', '%2f')}@${version}`;

function fakePnpm(files) {
  const wanted = () => Object.entries(JSON.parse(files[`${HOME}/package.json`]).dependencies);
  return (argv) => {
    if (argv.includes('--lockfile-only')) {
      const rows = wanted().map(
        ([name, version]) =>
          `  '${name}@${version}':\n    resolution: {integrity: ${integrityOf(`${name}@${version}`)}}\n`
      );
      files[`${HOME}/pnpm-lock.yaml`] =
        `lockfileVersion: '9.0'\n\npackages:\n\n${rows.join('\n')}\nsnapshots:\n`;
    } else
      for (const [name, version] of wanted())
        files[`${HOME}/node_modules/${name}/package.json`] = JSON.stringify({ name, version });
  };
}

function world(
  t,
  releases,
  { failing = new Set(), answers = new Map(), entries = ENTRIES, files = {}, retire } = {}
) {
  const { npm, asked } = gate(releases, { failing, answers, sleep: async () => {} });
  const pnpm = fakePnpm(files);
  const queue = { tail: Promise.resolve() };
  const locks = {
    request(_, run) {
      const ran = queue.tail.then(run);
      queue.tail = ran.catch(() => {});
      return ran;
    },
  };
  const warned = [];
  t.mock.method(console, 'warn', (line) => warned.push(line));
  const naps = [];
  let slept = () => {};
  let rows = [];
  const tools = createTools({
    root: memory(files),
    kernel: {
      run: async (argv) => {
        if (argv.includes('pnpm')) pnpm(argv);
        return { status: 0, stdout: '', stderr: '' };
      },
    },
    npm,
    entries,
    retire,
    patience: 20,
    locks,
    emit: (list) => {
      rows = list;
    },
    sleep: (ms) =>
      new Promise((wake) => {
        naps.push({ ms, wake });
        slept();
      }),
  });
  const napping = (count) =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error(`waited 5 s for nap ${count} and saw ${naps.length}`)),
        5000
      );
      slept = () => {
        if (naps.length < count) return;
        clearTimeout(timer);
        resolve();
      };
      slept();
    });
  const again = async () => {
    const next = naps.length + 1;
    naps.at(-1).wake();
    await napping(next);
  };
  return {
    files,
    failing,
    asked,
    warned,
    naps,
    tools,
    napping,
    again,
    drained: () => queue.tail,
    row: (id) => rows.find((row) => row.id === `tools:${id}`),
    version: (name) =>
      JSON.parse(files[`${HOME}/node_modules/${name}/package.json`] ?? '{}').version,
    placeholder: (name) => files[`${SHIMS}/bin/${name}`],
  };
}

test('a tool whose npm lookup throws at the start is looked for again and installed; until then its row says why with Retry, its commands say SLICC couldn’t get it, and the log has the reason', async (t) => {
  const at = world(t, [RIPGREP, NEW], { failing: new Set([LATEST]) });
  await at.tools.settle();
  assert.equal(at.version(RG), RIPGREP.version);
  assert.deepEqual(
    [at.row('awk').state, at.row('awk').error, at.row('awk').actions],
    ['failed', "Couldn't reach npm for gawk's version (Failed to fetch). Retry.", ['retry']]
  );
  for (const name of ['awk', 'gawk'])
    assert.equal(
      at.placeholder(name),
      `#!/bin/sh\necho "${name}: SLICC couldn't get it yet; Install / Update shows why" >&2\nexit 127\n`
    );
  assert.equal(at.placeholder('rg'), undefined, 'an installed tool has no placeholder');
  assert.deepEqual(at.warned, [
    "tools: gawk isn't installed: Couldn't reach npm for gawk's version (Failed to fetch). Retry.",
  ]);

  await at.napping(1);
  await at.again();
  assert.equal(at.row('awk').state, 'failed', 'npm is still down at the first new look');
  at.failing.clear();
  at.asked.length = 0;
  at.naps.at(-1).wake();
  await at.drained();
  await new Promise((resolve) => setImmediate(resolve));
  await at.drained();
  assert.equal(at.version(AWK), NEW.version);
  assert.equal(at.row('awk').state, 'installed');
  assert.deepEqual(
    Object.keys(at.files).filter((path) => path.startsWith(PENDING)),
    [],
    'the placeholders are gone'
  );
  assert.deepEqual(
    at.asked.filter(({ url }) => url.includes(`${RG}/latest`)),
    [],
    'an installed tool isn’t looked up again'
  );
  assert.equal(at.naps.length, 2, 'SLICC stops looking once every tool is there');
});

for (const [what, how] of [
  ['isn’t on npm yet', { answers: new Map([[attestation(NEW), [404]]]) }],
  ['can’t be fetched', { failing: new Set([attestation(NEW)]) }],
])
  test(`when the newest release’s attestation ${what}, the newest older release that passes is installed at the start`, async (t) => {
    const at = world(t, [RIPGREP, awk('5.4.1-7'), OLD, NEW], how);
    await at.tools.settle();
    assert.equal(at.version(AWK), OLD.version, JSON.stringify(at.row('awk')));
    assert.equal(at.row('awk').state, 'installed');
    assert.equal(at.row('awk').newer.version, NEW.version);
    assert.equal(at.placeholder('awk'), undefined);
    assert.deepEqual([at.naps.length, at.warned], [0, []]);
  });

test('a tool with no release that passes keeps its reason and Retry, and SLICC looks again five times in ten minutes, each pause longer, then stops', async (t) => {
  const unproved = { provenance: false };
  const at = world(t, [RIPGREP, awk('5.4.2-1', unproved), awk('5.4.2-2', unproved)]);
  await at.tools.settle();
  await at.napping(1);
  for (let i = 1; i < AGAIN.length; i += 1) await at.again();
  at.naps.at(-1).wake();
  await new Promise((resolve) => setImmediate(resolve));
  await at.drained();
  const waits = at.naps.map(({ ms }) => ms);
  assert.deepEqual(waits, AGAIN);
  assert.deepEqual(
    waits,
    [...waits].sort((a, b) => a - b)
  );
  assert.equal(
    waits.reduce((sum, ms) => sum + ms),
    10 * 60 * 1000
  );
  assert.equal(at.warned.length, AGAIN.length + 1, at.warned.join('\n'));
  assert.equal(at.version(AWK), undefined);
  assert.equal(at.row('awk').state, 'failed');
  assert.match(at.row('awk').error, /^Not offered: npm has no record of where it was built\.$/);
  assert.deepEqual(at.row('awk').actions, ['retry']);
  assert.match(at.placeholder('awk'), /couldn't get it yet/);
});

test('with npm out of reach, every command of every tool SLICC lists answers that SLICC couldn’t get it yet', async (t) => {
  const shipped = await readFile(new URL('../../src/packages/tools.json', import.meta.url), 'utf8');
  t.mock.method(globalThis, 'fetch', async () => new Response(shipped));
  const entries = await loadTools('https://seven.test/packages/');
  const listed = Object.values(JSON.parse(shipped)).flatMap(({ commands }) => commands ?? []);
  assert.ok(listed.includes('awk') && listed.includes('ps'), listed.join(' '));
  const at = world(t, [], { entries });
  await at.tools.settle();
  assert.deepEqual(
    listed.filter((name) => !/couldn't get it yet/.test(at.placeholder(name) ?? '')),
    []
  );
});

test('a tool the base set used to have moves to its own folder although the installer doesn’t answer', async (t) => {
  const old = `node_modules/${AWK}/package.json`;
  const at = world(t, [RIPGREP, NEW], {
    files: { [old]: JSON.stringify({ name: AWK, version: OLD.version }) },
    retire: () => new Promise(() => {}),
  });
  await at.tools.settle();
  assert.equal(at.version(AWK), NEW.version);
  assert.equal(at.files[old], undefined);
  assert.deepEqual(at.warned, ["tools: the installer didn't answer retire"]);
});
