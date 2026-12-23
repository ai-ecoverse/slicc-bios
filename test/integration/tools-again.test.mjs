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

function fakePnpm(files, broken) {
  const runs = [];
  const at = (name) => `${HOME}/node_modules/${name}/package.json`;
  const wanted = () => Object.entries(JSON.parse(files[`${HOME}/package.json`]).dependencies);
  const run = async (argv, { onStdout } = {}) => {
    const done = { status: 0, stdout: '', stderr: '' };
    if (!argv.includes('pnpm')) return done;
    if (argv.includes('--lockfile-only')) {
      const rows = wanted().map(
        ([name, version]) =>
          `  '${name}@${version}':\n    resolution: {integrity: ${integrityOf(`${name}@${version}`)}}\n`
      );
      files[`${HOME}/pnpm-lock.yaml`] =
        `lockfileVersion: '9.0'\n\npackages:\n\n${rows.join('\n')}\nsnapshots:\n`;
      return done;
    }
    const missing = wanted().filter(([name]) => !files[at(name)]);
    runs.push(missing.map(([name]) => name));
    const [stuck] = missing.filter(([name]) => broken.has(name));
    if (stuck) {
      const url = `${REGISTRY}${stuck[0]}/-/${stuck[0].split('/')[1]}-${stuck[1]}.tgz`;
      const event = {
        name: 'pnpm:request-retry',
        level: 'debug',
        attempt: 1,
        maxRetries: 2,
        timeout: 10000,
        method: 'GET',
        url,
        error: { message: '404' },
      };
      onStdout?.(`${JSON.stringify(event)}\n`);
      return { ...done, status: 1 };
    }
    for (const [name, version] of wanted()) files[at(name)] = JSON.stringify({ name, version });
    return done;
  };
  return { run, runs };
}

function world(
  t,
  releases,
  {
    failing = new Set(),
    answers = new Map(),
    entries = ENTRIES,
    files = {},
    broken = new Set(),
    ...options
  } = {}
) {
  const { npm, asked } = gate(releases, { failing, answers, sleep: async () => {} });
  const pnpm = fakePnpm(files, broken);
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
    kernel: { run: pnpm.run },
    npm,
    entries,
    patience: 20,
    ...options,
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
    runs: pnpm.runs,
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

const FIRST = ['grep', 'jq', 'sed'].map((id) => ({
  id,
  label: id,
  package: `@ai-ecoverse/wasm-${id}`,
  first: true,
  commands: [id],
  requires: [],
}));
const [GREP, JQ, SED] = FIRST.map((entry) => entry.package);
const FIRSTS = [GREP, JQ, SED].map((name) => ({ name, version: '1.0.0-1' }));

test('one tarball that npm can’t deliver keeps only its own tool away: the first batch’s tools are installed one by one before the agent’s wait ends, the one pnpm named last', async (t) => {
  const held = Promise.withResolvers();
  const at = world(t, FIRSTS, {
    entries: FIRST,
    broken: new Set([JQ]),
    hold: held.promise,
  });
  const run = at.tools.settle();
  assert.equal(await at.tools.settled(), 'settled');
  assert.deepEqual(at.runs, [[GREP, JQ, SED], [GREP], [SED], [JQ]]);
  assert.deepEqual(
    [at.version(GREP), at.version(SED), at.version(JQ)],
    ['1.0.0-1', '1.0.0-1', undefined]
  );
  assert.match(at.row('jq').log, /wasm-jq-1\.0\.0-1\.tgz error \(404\)/);
  assert.match(at.placeholder('jq'), /couldn't get it yet/);
  assert.equal(at.placeholder('grep'), undefined);
  held.resolve();
  await run;
});

test('a first batch that fails after the agent’s wait is over is installed one by one in the second round', async (t) => {
  const broken = new Set([JQ]);
  const at = world(t, FIRSTS, { entries: FIRST, broken, cap: 0 });
  await at.tools.settle();
  assert.deepEqual(at.runs, [[GREP, JQ, SED], [GREP], [SED], [JQ]]);
  await at.napping(1);
  broken.clear();
  at.naps.at(-1).wake();
  await new Promise((resolve) => setImmediate(resolve));
  await at.drained();
  assert.deepEqual(at.runs.slice(4), [[JQ]]);
  assert.equal(at.row('jq').state, 'installed');
});

test('a second batch that fails is installed one by one at the next look', async (t) => {
  const entries = FIRST.map((entry) => ({ ...entry, first: false }));
  const at = world(t, FIRSTS, { entries, broken: new Set([JQ]) });
  await at.tools.settle();
  assert.deepEqual(at.runs, [[GREP, JQ, SED]]);
  await at.napping(1);
  await at.again();
  assert.deepEqual(at.runs.slice(1), [[GREP], [SED], [JQ]]);
});

test('when pnpm fails for two tools in a row, the rest wait for the next look and keep their reason', async (t) => {
  const at = world(t, FIRSTS, { entries: FIRST, broken: new Set([JQ, GREP, SED]) });
  await at.tools.settle();
  assert.deepEqual(at.runs, [[GREP, JQ, SED], [JQ], [SED]]);
  assert.deepEqual(
    FIRST.map(({ id }) => [at.row(id).state, /pnpm stopped with an error/.test(at.row(id).error)]),
    FIRST.map(() => ['failed', true])
  );
  assert.equal(
    await at.tools.act('tools:sed', 'retry').catch((error) => error.message),
    at.row('sed').error
  );
  assert.deepEqual(at.runs[3], [SED], 'the tool the user retries goes first');
  at.files[`${HOME}/node_modules/${GREP}/package.json`] = JSON.stringify({ version: '1.0.0-1' });
  await at.tools.refresh();
  assert.equal(at.row('grep').version, '1.0.0-1');
});
