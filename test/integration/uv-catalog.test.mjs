import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { createPackages, loadCatalog, RETIRED } from '../../src/seed/packages.js';
import { catalog as listed } from './catalog.mjs';
import { memory } from './memory-fixture.mjs';
import { drifted, PYTHON, recorded, recordedNpm, UV, uvDrift } from './uv-drift.mjs';

const OPTIONAL = new URL('../../src/packages/optional/', import.meta.url);
const GLOBAL = 'usr/local/share/pnpm/global/v11';
const SHIM = '@ai-ecoverse/wasix-uv-shim';
const record = await recorded();

test('on the recorded npm, seven offers Astral’s uv as uv with uv and uvx, on a kernel that meets its engines, pinning the very wasix-python the catalog’s range offers', async () => {
  const entry = (await listed())[UV];
  assert.deepEqual(
    [entry?.id, entry?.label, entry?.requires, entry?.replaces],
    ['uv', 'uv', ['python'], [SHIM]]
  );
  const [uv] = record[UV];
  const pin = uv.dependencies[PYTHON];
  assert.ok(
    record[PYTHON].some(({ version }) => version === pin),
    `the recording has wasix-python ${pin}`
  );
  assert.deepEqual(await uvDrift(recordedNpm(record)), {
    uv: uv.version,
    python: pin,
    pin,
    problems: [],
  });
});

test('a wasix-python release that wasi-uv doesn’t pin yet, or a wasi-uv that needs a newer kernel, is drift that names its cause', async () => {
  const later = drifted(record);
  const python = await uvDrift(recordedNpm(later.record));
  assert.deepEqual(python.problems, [later.cause]);
  assert.equal(
    later.cause,
    `wasi-uv ${later.uv}'s python pin ${later.pin} differs from the catalog's offer ${later.offer}, so uv would bring a second Python (expected after a wasix-python release until homescoop re-pins wasi-uv)`
  );
  const uv = { ...record[UV][0], engines: { 'slicc-kernel': '>=99.0.0' } };
  const kernel = await uvDrift(recordedNpm({ ...record, [UV]: [uv] }));
  assert.deepEqual(kernel.problems, [`seven offers no ${UV}: needs slicc-kernel 99.0.0 or newer`]);
});

async function catalog() {
  const real = globalThis.fetch;
  globalThis.fetch = async (url) =>
    readFile(new URL(url)).then(
      (body) => new Response(body),
      () => new Response('not found', { status: 404 })
    );
  try {
    return await loadCatalog(OPTIONAL, {
      fetcher: async (url) => {
        throw new Error(`the bench asks npm nothing: ${url}`);
      },
    });
  } finally {
    globalThis.fetch = real;
  }
}

const PINS = {
  [PYTHON]: record[UV][0].dependencies[PYTHON],
  [UV]: record[UV][0].version,
  [SHIM]: '0.1.0-6',
};
const FLAGS =
  '--config.auto-install-peers=false --config.strict-peer-dependencies=false --config.minimum-release-age-exclude=@ai-ecoverse/*';
const NEEDS = { [UV]: PYTHON, [SHIM]: PYTHON };

function globalAdd(files, name, version) {
  const at = `${GLOBAL}/${name.split('/').pop()}`;
  const keys = [
    `${name}@${version}`,
    ...(NEEDS[name] ? [`${NEEDS[name]}@${PINS[NEEDS[name]]}`] : []),
  ];
  const locked = keys.map((key) => `  '${key}':\n    resolution: {integrity: sha512-${key}}\n`);
  files[`${at}/package.json`] = JSON.stringify({ dependencies: { [name]: version } });
  files[`${at}/pnpm-lock.yaml`] = `lockfileVersion: '9.0'\n\npackages:\n\n${locked.join('\n')}`;
  files[`${at}/node_modules/${name}/package.json`] = JSON.stringify({ name, version });
}

function bench() {
  const files = {};
  globalAdd(files, SHIM, PINS[SHIM]);
  const pnpm = [];
  const kernel = {
    async run(argv) {
      if (argv[0] !== 'pnpm') return { status: 0, stderr: '' };
      pnpm.push(argv.join(' '));
      const [, verb, , spec] = argv;
      const name = spec.slice(0, spec.lastIndexOf('@')) || spec;
      if (verb === 'add') globalAdd(files, name, spec.slice(name.length + 1));
      const at = `${GLOBAL}/${name.split('/').pop()}/`;
      if (verb === 'remove')
        for (const path of Object.keys(files)) if (path.startsWith(at)) delete files[path];
      return { status: 0, stderr: '' };
    },
  };
  const info = (name, commands) => ({ version: PINS[name], description: name, commands });
  const offers = new Map([
    [PYTHON, info(PYTHON, ['pip', 'pip3', 'python', 'python3'])],
    [UV, info(UV, ['uv', 'uvx'])],
  ]);
  const npm = {
    lookAll: async () => offers,
    offer: async ({ package: name }) => offers.get(name),
    gate: async () => null,
    insecure: () => null,
  };
  return { files, kernel, npm, pnpm };
}

test('with root’s old uv shim installed, the panel lists Astral’s uv to install and the shim as a retired row of its own; installing uv installs the catalog’s Python, removes the shim, then adds wasi-uv', async () => {
  const loaded = await catalog();
  const certs = JSON.parse(await readFile(new URL('../certs.json', OPTIONAL), 'utf8'));
  assert.deepEqual(
    Object.keys(certs).filter((key) => key.startsWith(`${SHIM}@`)),
    [],
    'the shim stays withdrawn'
  );
  const { files, kernel, npm, pnpm } = bench();
  const packages = createPackages({
    catalog: { ...loaded, npm },
    root: memory(files),
    kernel,
    global: GLOBAL,
    ask: async () => true,
    emit: () => {},
  });
  const rows = () =>
    packages
      .list()
      .filter((row) => ['python', 'uv', 'uv-shim'].includes(row.id))
      .map(({ id, label, state, version, actions, description }) => ({
        id,
        label,
        state,
        version,
        actions,
        ...(description === RETIRED ? { retired: true } : {}),
      }));
  await packages.refresh();
  await packages.check({ force: true });
  const ids = packages.list().map(({ id }) => id);
  assert.deepEqual(
    ids.filter((id, at) => ids.indexOf(id) !== at),
    []
  );
  assert.deepEqual(rows(), [
    { id: 'python', label: 'Python', state: 'available', version: null, actions: ['install'] },
    { id: 'uv', label: 'uv', state: 'available', version: null, actions: ['install'] },
    {
      id: 'uv-shim',
      label: 'uv shim (pip and venv)',
      state: 'installed',
      version: PINS[SHIM],
      actions: ['remove'],
      retired: true,
    },
  ]);
  await packages.act('uv', 'install');
  assert.deepEqual(pnpm, [
    `pnpm add -g ${PYTHON}@${PINS[PYTHON]} ${FLAGS} --reporter=ndjson`,
    `pnpm remove -g ${SHIM} --reporter=ndjson`,
    `pnpm add -g ${UV}@${PINS[UV]} ${FLAGS} --reporter=ndjson`,
  ]);
  assert.deepEqual(rows(), [
    {
      id: 'python',
      label: 'Python',
      state: 'installed',
      version: PINS[PYTHON],
      actions: ['remove'],
    },
    { id: 'uv', label: 'uv', state: 'installed', version: PINS[UV], actions: ['remove'] },
  ]);
  assert.equal(packages.list().find(({ id }) => id === 'uv').warnings, undefined);
});

test('when uv, or a newer Python, fails its check after pnpm added it, seven puts back the shim or the older Python with the same pnpm options', async () => {
  const loaded = await catalog();
  const { files, kernel, npm, pnpm } = bench();
  const older = '3.15.3-1';
  globalAdd(files, PYTHON, older);
  const packages = createPackages({
    catalog: { ...loaded, npm: { ...npm, gate: async () => ({ why: 'the bench refuses it' }) } },
    root: memory(files),
    kernel,
    global: GLOBAL,
    ask: async () => true,
    emit: () => {},
  });
  await packages.refresh();
  await packages.check({ force: true });
  await assert.rejects(packages.act('uv', 'install'), /the bench refuses it/);
  assert.deepEqual(pnpm.splice(0), [
    `pnpm remove -g ${SHIM} --reporter=ndjson`,
    `pnpm add -g ${UV}@${PINS[UV]} ${FLAGS} --reporter=ndjson`,
    `pnpm remove -g ${UV} --reporter=ndjson`,
    `pnpm add -g ${SHIM}@${PINS[SHIM]} ${FLAGS} --reporter=ndjson`,
  ]);
  await assert.rejects(packages.act('python', 'update'), /the bench refuses it/);
  assert.deepEqual(pnpm, [
    `pnpm add -g ${PYTHON}@${PINS[PYTHON]} ${FLAGS} --reporter=ndjson`,
    `pnpm add -g ${PYTHON}@${older} ${FLAGS} --reporter=ndjson`,
  ]);
});
