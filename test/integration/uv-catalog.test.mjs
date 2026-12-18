import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { download } from '../../node_modules/@ai-ecoverse/slicc-shared-web/harness/cdn.mjs';
import { satisfies } from '../../src/seed/beta.js';
import { createPackages, loadCatalog, RETIRED } from '../../src/seed/packages.js';
import { npmOf } from './catalog.mjs';

const OPTIONAL = new URL('../../src/packages/optional/', import.meta.url);
const REGISTRY = 'https://registry.npmjs.org/';
const GLOBAL = 'usr/local/share/pnpm/global/v11';
const UV = '@ai-ecoverse/wasi-uv';
const SHIM = '@ai-ecoverse/wasix-uv-shim';
const PYTHON = '@ai-ecoverse/wasix-python';
const KERNEL = '@ai-ecoverse/slicc-kernel';

test('seven offers Astral’s uv as uv: wasi-uv at npm’s latest that passes the gate, with uv and uvx, on a kernel that meets its engines, pinning the very wasix-python the catalog offers', async () => {
  const { entries, npm } = await npmOf();
  const entry = entries[UV];
  assert.deepEqual(
    [entry?.id, entry?.label, entry?.requires, entry?.replaces],
    ['uv', 'uv', ['python'], [SHIM]]
  );
  const [uv, python] = await Promise.all(
    [UV, PYTHON].map((name) => npm.offer({ ...entries[name], package: name }))
  );
  assert.equal(uv.withheld, undefined, uv.withheld);
  assert.equal(python.withheld, undefined, python.withheld);
  assert.deepEqual(uv.commands, ['uv', 'uvx']);
  const doc = JSON.parse(await download(`${REGISTRY}${UV}/${encodeURIComponent(uv.version)}`));
  assert.equal(
    doc.dependencies?.[PYTHON],
    python.version,
    `wasi-uv ${uv.version} pins wasix-python ${doc.dependencies?.[PYTHON]}; the catalog's Python (${entries[PYTHON].range}) offers ${python.version}`
  );
  const lock = JSON.parse(await readFile(new URL('../package-lock.json', OPTIONAL), 'utf8'));
  const kernel = lock.packages[`node_modules/${KERNEL}`].version;
  const floor = doc.engines?.['slicc-kernel'];
  assert.ok(satisfies(kernel, floor), `slicc-kernel ${kernel} doesn't meet wasi-uv's ${floor}`);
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

function memory(files) {
  const kinds = (prefix) => {
    const found = new Map();
    for (const path of Object.keys(files)) {
      if (!path.startsWith(prefix)) continue;
      const [name, ...rest] = path.slice(prefix.length).split('/');
      found.set(name, rest.length ? 'directory' : 'file');
    }
    return found;
  };
  const dir = (prefix) => ({
    kind: 'directory',
    name: prefix.split('/').filter(Boolean).pop() ?? '',
    async getDirectoryHandle(name, { create } = {}) {
      if (!create && kinds(prefix).get(name) !== 'directory')
        throw new DOMException(name, 'NotFoundError');
      return dir(`${prefix}${name}/`);
    },
    async getFileHandle(name, { create } = {}) {
      const path = `${prefix}${name}`;
      if (!(path in files) && !create) throw new DOMException(name, 'NotFoundError');
      return {
        kind: 'file',
        name,
        getFile: async () => ({ text: async () => files[path] }),
        createWritable: async () => ({
          write: async (data) => {
            files[path] = String(data);
          },
          close: async () => {},
        }),
      };
    },
    async *values() {
      for (const [name, kind] of kinds(prefix))
        yield kind === 'directory' ? dir(`${prefix}${name}/`) : { kind, name };
    },
  });
  return dir('');
}

const PINS = { [PYTHON]: '3.15.3-3', [UV]: '0.13.14-2', [SHIM]: '0.1.0-6' };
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
    `pnpm add -g ${PYTHON}@${PINS[PYTHON]}`,
    `pnpm remove -g ${SHIM}`,
    `pnpm add -g ${UV}@${PINS[UV]}`,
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
