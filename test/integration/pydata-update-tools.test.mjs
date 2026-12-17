import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { FILES } from '../../src/seed/projects.js';
import { actPackage, boot, ready, run, screen, shows } from './bios.mjs';
import {
  chrome,
  escaped,
  INSTALL,
  PROBE,
  read,
  registry,
  row,
  SERVED,
  shipped,
} from './pydata-update-fixture.mjs';

const PREVIOUS = 'test/integration/fixtures/pydata-numpy-2';

const SENTINEL = '/home/cone/pydata-sentinel';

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
