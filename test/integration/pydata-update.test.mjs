import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { after, before, describe, test } from 'node:test';
import { download } from '../../node_modules/@ai-ecoverse/slicc-shared-web/harness/cdn.mjs';
import { compare } from '../../src/seed/packages.js';
import { FILES } from '../../src/seed/projects.js';
import { actPackage, boot, ready, run, screen, shows } from './bios.mjs';
import { offered as latest } from './catalog.mjs';
import { launch } from './chrome.mjs';
import { fakeCatalog } from './fake-catalog.mjs';

const chrome = await launch({ timeout: 120000, persistent: true, intercept: [] });
const registry = await fakeCatalog(chrome.cdp);
after(() => chrome.close());

const INSTALL = { budget: 14 * 60 * 1000, stall: 8 * 60 * 1000 };
const PROBE = 5 * 60 * 1000;
const PYTHON = '@ai-ecoverse/wasix-python';
const OLD = '3.14.2-28';
const PACKAGES = [
  'py-python-dateutil',
  'py-tzdata',
  'py-six',
  'py-numpy',
  'py-pandas',
  'py-pillow',
  'py-scipy',
];
const repo = new URL('../../', import.meta.url);
const read = (path) => readFile(new URL(path, repo), 'utf8');
const SHIPPED = 'src/packages/optional/projects/pydata';
const PREVIOUS = 'test/integration/fixtures/pydata-numpy-2';
const SERVED = '/packages/optional/projects/pydata/';
const SENTINEL = '/home/cone/pydata-sentinel';

async function shipped(dir = SHIPPED) {
  const project = JSON.parse(await read(`${dir}/package.json`));
  const lock = await read(`${dir}/pnpm-lock.yaml`);
  const block = lock.slice(lock.indexOf('\npackages:\n'), lock.indexOf('\nsnapshots:\n'));
  const locked = Object.fromEntries(
    [...block.matchAll(/^ {2}'@ai-ecoverse\/([^@']+)@([^']+)':$/gm)].map(([, name, at]) => [
      name,
      at,
    ])
  );
  return { version: project.version, locked };
}

const escaped = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

async function earlier() {
  const catalog = JSON.parse(await read('src/packages/optional/catalog.json'));
  Object.assign(catalog[PYTHON], { range: '3.14.2', abi: 'cp314' });
  const url = `https://registry.npmjs.org/${PYTHON}`;
  const packument = JSON.parse(await download(url));
  for (const version of Object.keys(packument.versions))
    if (compare(version, OLD) > 0) delete packument.versions[version];
  packument['dist-tags'] = { latest: OLD };
  registry.docs.set(url, JSON.stringify(packument));
  const files = {
    '/packages/optional/catalog.json': `${JSON.stringify(catalog, null, 2)}\n`,
  };
  for (const name of FILES)
    files[`${SERVED}${name}`] = await read(`test/integration/fixtures/pydata-3.14/${name}`);
  return files;
}

const row = (page, id) =>
  page.evaluate(
    (id) =>
      document
        .querySelector('slicc-app')
        .model.updates.packages()
        .find((item) => item.id === id),
    id
  );

async function probe(page, mark) {
  const script = [
    "import sys, numpy, pandas; print('runs %d.%d' % sys.version_info[:2], numpy.__version__, pandas.__version__, numpy.__file__.startswith('/opt/slicc/pydata/'))",
  ].join('\n');
  await run(
    page,
    `clear; python3 -c "${script}"; echo "builds [$(find /opt/slicc/pydata -name '*.cpython-314*.so' | wc -l) $(find /opt/slicc/pydata -name '*.cpython-315*.so' | wc -l)]"; echo "pth [$(tr '\\n' ' ' < /opt/slicc/python/slicc-pydata.pth)]"; echo "${mark} $((6 * 7))"`
  );
  await shows(page, `${mark} 42`, PROBE);
  return (await screen(page)).replace(/\s+/g, ' ');
}

const IMPORTED =
  "import sys, json, pathlib, numpy._core._multiarray_umath as core; f = pathlib.Path(core.__file__); top = next(p for p in f.parents if (p / 'package.json').exists()); print('imports %d.%d' % sys.version_info[:2], sys.implementation.cache_tag, f.name, top, '[%s]' % json.loads((top / 'package.json').read_text())['version'])";

async function imported(page, mark) {
  await run(
    page,
    `clear; python3 -c "${IMPORTED}"; echo "project [$(jq -r .version /opt/slicc/pydata/package.json)]"; echo "copies [$(find /opt/slicc/pydata -path '*/py-numpy/package.json' | xargs jq -r .version | sort -u | tr '\\n' ' ')]"; echo "sentinel [$(sudo -u cone cat ${SENTINEL}) $(stat -c %U ${SENTINEL})]"; echo "${mark} $((6 * 7))"`
  );
  await shows(page, `${mark} 42`, PROBE);
  return (await screen(page)).replace(/\s+/g, ' ');
}

const numpy = (build) =>
  new RegExp(
    `imports 3\\.15 cpython-315 _multiarray_umath\\.cpython-315-\\S+\\.so /opt/slicc/pydata/node_modules/@ai-ecoverse/py-numpy \\[${escaped(build)}\\]`
  );

describe('a profile with the Python 3.14 data tools updates to 3.15 with Update: Python first, then the project, with nothing of 3.14 left', () => {
  let page;
  let finish;
  let files;
  let now;
  after(() => finish?.());
  before(async () => {
    page = await chrome.page({
      name: 'Python 3.14 to 3.15',
      filePath: import.meta.filename,
      after: (fn) => {
        finish = fn;
      },
    });
  });

  test('a profile installs the Python 3.14 data tools from the 3.14 catalog', async () => {
    files = await earlier();
    for (const [path, body] of Object.entries(files)) chrome.overrides.set(path, body);
    await boot(page);
    await page.until(() =>
      document
        .querySelector('slicc-app')
        .model.updates.packages()
        .some((item) => item.id === 'pydata' && item.offered === '2026.10.19')
    );
    assert.equal(await actPackage(page, 'pydata', 'install', INSTALL), 'ok');
    assert.deepEqual(
      [(await row(page, 'python')).version, (await row(page, 'pydata')).version],
      [OLD, '2026.10.19']
    );
    const before = await probe(page, 'before');
    assert.match(before, /runs 3\.14 2\.3\.2 2\.3\.2 True/);
    assert.match(before, /pth \[[^\]]*python3\.14\/site-packages/);
    assert.match(before, /builds \[[1-9]\d* 0\]/);
  });

  test('on the 3.15 catalog Python and the data tools show as outdated, and Update moves Python first, then the project', async () => {
    for (const path of Object.keys(files)) chrome.overrides.delete(path);
    registry.reset();
    await page.reload();
    await ready(page);
    await page.until(() => {
      const rows = document.querySelector('slicc-app').model.updates.packages();
      const state = (id) => rows.find((item) => item.id === id)?.state;
      return state('python') === 'outdated' && state('pydata') === 'outdated';
    });
    const offered = await row(page, 'pydata');
    assert.deepEqual(offered.actions, ['update', 'remove']);
    const project = await shipped();
    assert.equal(offered.offered, project.version);
    assert.equal(await actPackage(page, 'pydata', 'update', INSTALL), 'ok');
    now = { ...project, python: await latest(PYTHON) };
    const python = await row(page, 'python');
    const tools = await row(page, 'pydata');
    assert.deepEqual(
      [python.state, python.version, tools.state, tools.version],
      ['installed', now.python, 'installed', now.version]
    );
  });

  test('nothing of 3.14 is left: no cp314 file, no python3.14 path, no old version, pytz gone, and one copy of every package', async () => {
    const later = await probe(page, 'after');
    assert.match(later, /runs 3\.15 2\.5\.4 3\.0\.6 True/);
    assert.match(later, /builds \[0 [1-9]\d*\]/);
    assert.match(later, /pth \[[^\]]*python3\.15\/site-packages/);
    assert.doesNotMatch(later, /python3\.14/);
    await run(
      page,
      `clear; echo "left [$(find /opt/slicc/pydata /opt/slicc/python -name '*cpython-314*' | wc -l)] [$(find /opt/slicc/pydata /opt/slicc/python -path '*python3.14*' | wc -l)]"; echo "pytz [$(find /opt/slicc/pydata -path '*py-pytz*' | wc -l)]"; for p in ${PACKAGES.join(' ')}; do echo "$p [$(find /opt/slicc/pydata -path "*/@ai-ecoverse/$p/package.json" | xargs jq -r .version | sort -u | tr '\\n' ' ')] locked $(grep -o "^  '@ai-ecoverse/$p@[^']*'" /opt/slicc/pydata/pnpm-lock.yaml | sort -u | wc -l)"; done; echo "pythons [$(cat "$PNPM_HOME"/global/v11/*/node_modules/${PYTHON}/package.json | jq -r .version | sort -u | tr '\\n' ' ')]"; echo "checked $((6 * 7))"`
    );
    await shows(page, 'checked 42', PROBE);
    const left = (await screen(page)).replace(/\s+/g, ' ');
    assert.match(left, /left \[0\] \[0\]/);
    assert.match(left, /pytz \[0\]/);
    for (const name of PACKAGES)
      assert.match(left, new RegExp(`${name} \\[${escaped(now.locked[name])} \\] locked 1`), name);
    assert.match(left, new RegExp(`pythons \\[${escaped(now.python)} \\]`));
    assert.deepEqual(page.errors, []);
  });
});

describe('a profile with the shipped 2026.10.21 data tools updates them on the same Python 3.15 with Update: Python stays, and python3 imports the new numpy build from the project', () => {
  let page;
  let finish;
  let previous;
  let python;
  let now;
  after(() => finish?.());
  before(async () => {
    registry.reset();
    page = await chrome.page({
      name: 'Python data tools 2026.10.21 to now',
      filePath: import.meta.filename,
      after: (fn) => {
        finish = fn;
      },
    });
  });

  test('a profile installs the shipped 2026.10.21 data tools on the catalog’s Python 3.15, and python3 imports their numpy build from /opt/slicc/pydata', async () => {
    previous = await shipped(PREVIOUS);
    for (const name of FILES)
      chrome.overrides.set(`${SERVED}${name}`, await read(`${PREVIOUS}/${name}`));
    await boot(page);
    await page.until(
      (version) =>
        document
          .querySelector('slicc-app')
          .model.updates.packages()
          .some((item) => item.id === 'pydata' && item.offered === version),
      previous.version
    );
    assert.equal(await actPackage(page, 'pydata', 'install', INSTALL), 'ok');
    python = await row(page, 'python');
    const tools = await row(page, 'pydata');
    assert.deepEqual(
      [python.state, python.version, tools.state, tools.version],
      ['installed', python.offered, 'installed', previous.version]
    );
    await run(
      page,
      `clear; printf kept | sudo -u cone tee ${SENTINEL} >/dev/null; echo "kept $((40 + $?))"`
    );
    await shows(page, 'kept 4');
    assert.match(await screen(page), /kept 40/);
    const installed = await imported(page, 'before');
    assert.match(installed, numpy(previous.locked['py-numpy']));
    assert.match(installed, new RegExp(`project \\[${escaped(previous.version)}\\]`));
    assert.match(installed, new RegExp(`copies \\[${escaped(previous.locked['py-numpy'])} \\]`));
    assert.match(installed, /sentinel \[kept cone\]/);
  });

  test('with the shipped project the data tools show as outdated next to an installed Python, and Update installs the shipped project and leaves Python as it was', async () => {
    for (const name of FILES) chrome.overrides.delete(`${SERVED}${name}`);
    await page.reload();
    await ready(page);
    await page.until(
      () =>
        document
          .querySelector('slicc-app')
          .model.updates.packages()
          .find((item) => item.id === 'pydata')?.state === 'outdated'
    );
    now = await shipped();
    const offered = await row(page, 'pydata');
    assert.deepEqual(
      [offered.version, offered.offered, offered.actions],
      [previous.version, now.version, ['update', 'remove']]
    );
    const same = await row(page, 'python');
    assert.deepEqual([same.state, same.version], ['installed', python.version]);
    assert.equal(await actPackage(page, 'pydata', 'update', INSTALL), 'ok');
    const kept = await row(page, 'python');
    const tools = await row(page, 'pydata');
    assert.deepEqual(
      [kept.state, kept.version, tools.state, tools.version],
      ['installed', python.version, 'installed', now.version]
    );
  });

  test('python3 imports the shipped numpy build from /opt/slicc/pydata on 3.15 and cp315, the project holds no other numpy, and cone’s file is still there', async () => {
    const later = await imported(page, 'after');
    assert.match(later, numpy(now.locked['py-numpy']));
    assert.match(later, new RegExp(`project \\[${escaped(now.version)}\\]`));
    assert.match(later, new RegExp(`copies \\[${escaped(now.locked['py-numpy'])} \\]`));
    assert.match(later, /sentinel \[kept cone\]/);
    assert.deepEqual(page.errors, []);
  });
});
