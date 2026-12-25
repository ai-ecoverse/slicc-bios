import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { CACHE, createPackages, LISTING } from '../../src/seed/packages.js';

const XXD = '@ai-ecoverse/wasm-xxd';
const GLOBAL = 'usr/local/share/pnpm/global/v11';
const RECEIPT = 'var/lib/slicc/optional/pydata/package.json';
const RETIRED = 'var/lib/slicc/optional/olddata/package.json';
const SENTINEL = 'home/cone/sentinel.txt';
const UNREAD =
  "SLICC can't read the install receipt for Python data tools at /var/lib/slicc/optional/pydata/package.json, so it can't tell which version is installed. Retry checks the receipt again without reinstalling the project.";
const UNREAD_RETIRED =
  "SLICC can't read the install receipt for Old data tools at /var/lib/slicc/optional/olddata/package.json, so it can't tell which version is installed. Retry checks the receipt again without reinstalling the project.";

const read = async (path) =>
  JSON.parse(await readFile(new URL(`../../src/packages/optional/${path}`, import.meta.url)));
const catalog = await read('catalog.json');
const project = await read('projects/pydata/package.json');
const pth = 'opt/slicc/python/slicc-pydata.pth';
const OLD = `${JSON.stringify({ name: project.name, version: '2026.10.19', pth })}\n`;
const entries = Object.entries(catalog).map(([name, entry]) =>
  entry.kind === 'project'
    ? {
        ...entry,
        package: project.name,
        requires: entry.requires ?? [],
        offered: project.version,
        project: { name: project.name, version: project.version, files: {} },
      }
    : { ...entry, package: name, requires: entry.requires ?? [], offered: null }
);
const retired = [
  {
    id: 'olddata',
    label: 'Old data tools',
    kind: 'project',
    package: 'slicc-old-data',
    description: 'No longer offered.',
    requires: [],
    offered: null,
    retired: true,
  },
];
const npm = {
  lookAll: async () => new Map([[XXD, { version: '1.0.0', description: 'Hex dumps.' }]]),
  insecure: () => null,
};

function memory(files, unreadable) {
  const ops = [];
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
        async getFile() {
          if (unreadable.has(path)) throw new DOMException(path, 'NotReadableError');
          return { text: async () => files[path] };
        },
        createWritable: async () => ({
          write: async (data) => {
            ops.push(`write ${path}`);
            files[path] = String(data);
          },
          close: async () => {},
        }),
      };
    },
    async removeEntry(name) {
      ops.push(`remove ${prefix}${name}`);
      for (const path of Object.keys(files))
        if (path === `${prefix}${name}` || path.startsWith(`${prefix}${name}/`)) delete files[path];
    },
    async *values() {
      for (const [name, kind] of kinds(prefix))
        yield kind === 'directory' ? dir(`${prefix}${name}/`) : { kind, name };
    },
  });
  return { root: dir(''), ops };
}

function bench(receipt, { unreadable = false, old } = {}) {
  const files = {
    [`${GLOBAL}/xxd/package.json`]: JSON.stringify({ dependencies: { [XXD]: '1.0.0' } }),
    [`${GLOBAL}/xxd/pnpm-lock.yaml`]: "lockfileVersion: '9.0'\n",
    [`${GLOBAL}/xxd/node_modules/${XXD}/package.json`]: JSON.stringify({
      name: XXD,
      version: '1.0.0',
    }),
    'opt/slicc/pydata/package.json': JSON.stringify({ name: project.name }),
    'opt/slicc/pydata/node_modules/py-numpy/package.json': '{}',
    'opt/slicc/python/slicc-pydata.pth': '/opt/slicc/pydata/node_modules/py-numpy/site\n',
    'opt/slicc/python/sitecustomize.py': "import site\n\nsite.addsitedir('/opt/slicc/python')\n",
    'var/lib/slicc/optional/pydata/readable': '1\n',
    [SENTINEL]: 'mine\n',
    ...(receipt === undefined ? {} : { [RECEIPT]: receipt }),
    ...(old === undefined ? {} : { [RETIRED]: old }),
  };
  const { root, ops } = memory(files, new Set(unreadable ? [RECEIPT] : []));
  const packages = createPackages({
    catalog: { entries, retired, npm },
    root,
    kernel: {},
    global: GLOBAL,
    ask: async () => true,
    emit: () => {},
  });
  const row = (id) => {
    const found = packages.list().find((one) => one.id === id);
    if (!found) return found;
    const { state, version, actions, error } = found;
    return { state, version, actions, error };
  };
  const kept = () => {
    const now = { ...files };
    delete now[LISTING];
    delete now[CACHE];
    return now;
  };
  const listing = [`write ${LISTING}`, `write ${CACHE}`];
  const touched = () => ops.filter((op) => !listing.includes(op));
  return { files, ops, packages, row, kept, touched };
}

const INSTALLED = { state: 'installed', version: '1.0.0', actions: ['remove'], error: null };
const AVAILABLE = { state: 'available', version: null, actions: ['install'], error: null };
const OUTDATED = {
  state: 'outdated',
  version: '2026.10.19',
  actions: ['update', 'remove'],
  error: null,
};
const UNKNOWN = { state: 'failed', version: null, actions: ['retry'], error: UNREAD };
const ordinary = [`write ${LISTING}`, `write ${CACHE}`, `write ${LISTING}`];

test('a data tools receipt that is empty, cut short, names no version or can’t be read fails just that row with a Retry, while xxd stays installed and only the ordinary listing and npm cache are written', async () => {
  const cases = [
    ['an old valid receipt', OLD, {}, OUTDATED],
    ['no receipt', undefined, {}, AVAILABLE],
    ['an empty receipt', '', {}, UNKNOWN],
    ['a receipt cut short', OLD.slice(0, 30), {}, UNKNOWN],
    ['a receipt with no version', '{}\n', {}, UNKNOWN],
    ['a receipt it can’t read', OLD, { unreadable: true }, UNKNOWN],
  ];
  for (const [name, receipt, options, expected] of cases) {
    const { ops, packages, row, kept } = bench(receipt, options);
    const before = kept();
    const refreshed = await packages.refresh().then(
      () => 'listed',
      (error) => error.message
    );
    assert.deepEqual(row('xxd'), INSTALLED, name);
    assert.equal(refreshed, 'listed', name);
    assert.deepEqual(row('pydata'), expected, name);
    assert.equal(row('olddata'), undefined, name);
    const kinds = new Set(packages.list().map(({ kind }) => kind));
    assert.deepEqual(kinds, new Set([undefined, 'project', 'runtime']), name);
    assert.deepEqual(ops, ordinary, name);
    assert.deepEqual(kept(), before, name);
  }
});

test('once a good refresh has listed the data tools, a receipt cut short drops Update and Remove, refuses Install, Update and Remove, and a Retry checks it again without changing the project, its receipt or other files; the next refresh after it parses again shows Update', async () => {
  const { files, ops, packages, row, kept, touched } = bench(OLD);
  await packages.refresh();
  assert.deepEqual(row('pydata'), OUTDATED);
  ops.length = 0;
  files[RECEIPT] = OLD.slice(0, 30);
  const before = kept();
  const refreshed = await packages.refresh().then(
    () => 'listed',
    (error) => error.message
  );
  assert.deepEqual([row('xxd'), row('pydata')], [INSTALLED, UNKNOWN]);
  assert.equal(refreshed, 'listed');
  for (const action of ['install', 'update', 'remove'])
    await assert.rejects(packages.act('pydata', action), { message: UNREAD }, action);
  await packages.act('pydata', 'retry');
  assert.deepEqual([row('xxd'), row('pydata')], [INSTALLED, UNKNOWN]);
  assert.deepEqual([touched(), kept()], [[], before]);
  files[RECEIPT] = OLD;
  await packages.refresh();
  assert.deepEqual([row('xxd'), row('pydata')], [INSTALLED, OUTDATED]);
  files[RECEIPT] = '';
  await packages.refresh();
  assert.deepEqual(row('pydata'), UNKNOWN);
  files[RECEIPT] = OLD;
  await packages.act('pydata', 'retry');
  assert.deepEqual([row('xxd'), row('pydata')], [INSTALLED, OUTDATED]);
  assert.deepEqual(touched(), []);
  assert.equal(files[SENTINEL], 'mine\n');
});

test('an Update whose receipt was cut short since the last refresh stops before anything runs or a project file changes, and Retry once it parses again offers Update, not the failure', async () => {
  const { files, ops, packages, row, kept, touched } = bench(OLD);
  await packages.refresh();
  ops.length = 0;
  files[RECEIPT] = OLD.slice(0, 30);
  const before = kept();
  await assert.rejects(packages.act('pydata', 'update'), { message: UNREAD });
  assert.deepEqual([row('xxd'), row('pydata')], [INSTALLED, UNKNOWN]);
  assert.deepEqual([touched(), kept()], [[], before]);
  files[RECEIPT] = OLD;
  await packages.act('pydata', 'retry');
  assert.deepEqual([row('xxd'), row('pydata')], [INSTALLED, OUTDATED]);
  assert.deepEqual(touched(), []);
});

test('a retired project whose receipt is cut short still shows, failed with a Retry, refuses Remove, and shows Remove once its receipt parses again', async () => {
  const valid = `${JSON.stringify({ name: 'slicc-old-data', version: '1.0.0', pth: null })}\n`;
  const { files, ops, packages, row, touched } = bench(undefined, { old: valid.slice(0, 20) });
  await packages.refresh();
  const failed = { state: 'failed', version: null, actions: ['retry'], error: UNREAD_RETIRED };
  assert.deepEqual([row('xxd'), row('olddata')], [INSTALLED, failed]);
  ops.length = 0;
  await assert.rejects(packages.act('olddata', 'remove'), { message: UNREAD_RETIRED });
  assert.deepEqual([row('olddata'), touched()], [failed, []]);
  files[RETIRED] = valid;
  await packages.refresh();
  assert.deepEqual(row('olddata'), INSTALLED);
});

test('installing the data tools next to an outdated Python runs pnpm add -g for the offered Python first, then the project’s pnpm install, and points the project’s .pth at its site-packages', async () => {
  const PYTHON = '@ai-ecoverse/wasix-python';
  const OFFERED = '3.15.3-1';
  const BY_HAND = '3.14.2-20';
  const at = `${GLOBAL}/python`;
  const python = (version) => ({
    [`${at}/package.json`]: JSON.stringify({
      dependencies: { [PYTHON]: version },
    }),
    [`${at}/pnpm-lock.yaml`]: `lockfileVersion: '9.0'\n\npackages:\n\n  '${PYTHON}@${version}':\n    resolution: {}\n\nsnapshots:\n`,
    [`${at}/node_modules/${PYTHON}/package.json`]: JSON.stringify({
      name: PYTHON,
      version,
    }),
  });
  const files = { ...python(BY_HAND) };
  const { root } = memory(files, new Set());
  const ran = [];
  const kernel = {
    async run(argv, { cwd }) {
      ran.push(`${cwd} ${argv.join(' ')}`);
      const added = argv[0] === 'pnpm' && argv[1] === 'add' && argv[3]?.startsWith(`${PYTHON}@`);
      if (added) Object.assign(files, python(argv[3].slice(PYTHON.length + 1)));
      if (argv[0] === 'pnpm' && argv[1] === 'install')
        files['opt/slicc/pydata/node_modules/@ai-ecoverse/py-numpy/package.json'] = JSON.stringify({
          version: '2.5.4-5',
          slicc: { python: { sitePackages: 'lib/python3.15/site-packages' } },
        });
      return { status: 0, stderr: '' };
    },
  };
  const info = { version: OFFERED, description: 'Python.' };
  const packages = createPackages({
    catalog: {
      entries: entries.filter(({ id }) => id === 'python' || id === 'pydata'),
      retired: [],
      npm: {
        lookAll: async () => new Map([[PYTHON, info]]),
        offer: async () => info,
        gate: async () => null,
        insecure: () => null,
      },
    },
    root,
    kernel,
    global: GLOBAL,
    ask: async () => true,
    emit: () => {},
  });
  const row = (id) => {
    const { kind, state, version, offered } = packages.list().find((one) => one.id === id);
    return [id, kind, state, version, offered];
  };
  await packages.refresh();
  assert.deepEqual(
    [row('python'), row('pydata')],
    [
      ['python', undefined, 'outdated', BY_HAND, OFFERED],
      ['pydata', 'project', 'available', null, project.version],
    ]
  );
  await packages.act('pydata', 'install');
  const steps = ran.filter((line) => / pnpm (add|install) /.test(line));
  assert.deepEqual(steps, [
    `/home pnpm add -g ${PYTHON}@${OFFERED} --config.auto-install-peers=false --config.strict-peer-dependencies=false --config.minimum-release-age-exclude=@ai-ecoverse/* --reporter=ndjson`,
    '/opt/slicc/pydata pnpm install --frozen-lockfile --trust-lockfile --reporter=ndjson',
  ]);
  assert.deepEqual(
    [row('python'), row('pydata')],
    [
      ['python', undefined, 'installed', OFFERED, OFFERED],
      ['pydata', 'project', 'installed', project.version, project.version],
    ]
  );
  assert.equal(
    files['opt/slicc/python/slicc-pydata.pth'],
    '/opt/slicc/pydata/node_modules/@ai-ecoverse/py-numpy/lib/python3.15/site-packages\n'
  );
});
