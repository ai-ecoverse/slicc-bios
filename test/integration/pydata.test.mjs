import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { after, before, describe, test } from 'node:test';
import { actPackage, boot, run, screen, shows } from './bios.mjs';
import { launch } from './chrome.mjs';

const chrome = await launch({ timeout: 120000, persistent: true });
after(() => chrome.close());

const RUN = 5 * 60 * 1000;
const REMOVE = 5 * 60 * 1000;
const PTH = 'opt/slicc/python/slicc-pydata.pth';
const RECEIPT = 'var/lib/slicc/optional/pydata/package.json';
const LOCK = 'opt/slicc/pydata/pnpm-lock.yaml';

const SCRIPT = [
  'import sys',
  "print('python %d.%d' % sys.version_info[:2])",
  'import numpy',
  "print('numpy', numpy.__version__, numpy.__file__.startswith('/opt/slicc/pydata/'))",
  'import pandas',
  "print('pandas', pandas.__version__)",
  'import matplotlib',
  "print('matplotlib', matplotlib.__version__)",
  'import PIL',
  "print('pillow', PIL.__version__)",
  'import scipy',
  "print('scipy', scipy.__version__, scipy.__file__.startswith('/opt/slicc/pydata/'))",
  '',
].join('\n');

const row = (page, id) =>
  page.evaluate(
    (id) =>
      document
        .querySelector('slicc-app')
        .model.updates.packages()
        .find((item) => item.id === id),
    id
  );

const exists = (page, path) =>
  page.evaluate(async (path) => {
    let dir = await navigator.storage.getDirectory();
    const names = path.split('/');
    const name = names.pop();
    try {
      for (const part of names) dir = await dir.getDirectoryHandle(part);
      await dir.getFileHandle(name).catch(() => dir.getDirectoryHandle(name));
      return true;
    } catch {
      return false;
    }
  }, path);

const file = (page, path, data) =>
  page.evaluate(
    async ([path, data]) => {
      let dir = await navigator.storage.getDirectory();
      const names = path.split('/');
      const name = names.pop();
      for (const part of names) dir = await dir.getDirectoryHandle(part);
      const handle = await dir.getFileHandle(name);
      if (data === null) return (await handle.getFile()).text();
      const writable = await handle.createWritable();
      await writable.write(data);
      await writable.close();
      return data;
    },
    [path, data]
  );

const color = (page, value) =>
  page.evaluate((value) => {
    const app = document.querySelector('slicc-app');
    if (app.color !== value) app.toggleColor();
  }, value);

async function showRow(page) {
  await page.evaluate(() => document.querySelector('slicc-app').show('updates'));
  await page.until(
    () =>
      !!document
        .querySelector('slicc-app')
        .dock.content('updates')
        ?.shadowRoot?.querySelector('li[data-id="pydata"]')
  );
  await page.evaluate(() =>
    document
      .querySelector('slicc-app')
      .dock.content('updates')
      .shadowRoot.querySelector('li[data-id="python"]')
      .scrollIntoView({ block: 'start' })
  );
  await new Promise((resolve) => setTimeout(resolve, 300));
}

async function shots(page, name) {
  await color(page, 'light');
  await showRow(page);
  await page.screenshot(new URL(`${name}-light.png`, page.dir));
  await color(page, 'dark');
  await page.screenshot(new URL(`${name}-dark.png`, page.dir));
  await color(page, 'light');
  await page.send('Emulation.setDeviceMetricsOverride', {
    width: 420,
    height: 800,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await page.until(() => document.querySelector('slicc-app').screen === 'phone');
  await showRow(page);
  await page.screenshot(new URL(`${name}-420.png`, page.dir));
  await page.send('Emulation.clearDeviceMetricsOverride');
  await page.until(() => document.querySelector('slicc-app').screen === 'desktop');
}

describe('Python data tools are back as attested builds: they install as one project next to the catalog’s Python, compute, and remove cleanly', () => {
  let page;
  let finish;
  after(() => finish?.());
  before(async () => {
    page = await chrome.page({
      name: 'Python data tools',
      filePath: import.meta.filename,
      after: (fn) => {
        finish = fn;
      },
    });
    await boot(page);
  });

  test('the catalog offers them, next to a Python that isn’t installed yet', async () => {
    await page.until(() =>
      document
        .querySelector('slicc-app')
        .model.updates.packages()
        .some((item) => item.id === 'pydata')
    );
    const listed = await row(page, 'pydata');
    assert.equal(listed.state, 'available');
    assert.deepEqual(listed.actions, ['install']);
    assert.equal(listed.label, 'Python data tools');
    assert.match(listed.description, /^numpy, pandas, matplotlib and scipy for Python/);
    assert.match(listed.notes.join(' '), /scipy\.odr/);
    assert.deepEqual(listed.requires, ['python']);
    assert.equal((await row(page, 'python')).state, 'available');
    await shots(page, 'pydata-before');
  });

  test('installing them installs the catalog’s Python first, then one project with a single numpy and no Python of its own, readable by every user', async () => {
    const result = await actPackage(page, 'pydata', 'install', {
      budget: 14 * 60 * 1000,
      stall: 8 * 60 * 1000,
    });
    const quota = await page.evaluate(() => navigator.storage.estimate());
    assert.equal(
      result,
      'ok',
      `${(await row(page, 'pydata')).log}\nquota ${JSON.stringify(quota)}`
    );
    const python = await row(page, 'python');
    assert.equal(python.state, 'installed');
    assert.equal(python.version, python.offered);
    const installed = await row(page, 'pydata');
    assert.equal(installed.state, 'installed');
    assert.equal(installed.version, installed.offered);
    assert.equal(installed.warnings, undefined);
    assert.ok(await exists(page, PTH));
    assert.ok(await exists(page, 'opt/slicc/python/sitecustomize.py'));
    await run(
      page,
      `clear; find /opt/slicc \\( ! -perm -o=r -printf 'unreadable\\n' \\) , \\( -type d ! -perm -o=x -printf 'unlisted\\n' \\) , \\( -path '/opt/slicc/pydata/*' -path '*/py-numpy/package.json' -printf 'numpy %p\\n' \\) , \\( -path '/opt/slicc/pydata/*' -name 'wasix-python*' -printf 'python\\n' \\) > /tmp/pydata-found; echo "unreadable $(grep -c '^unreadable$' /tmp/pydata-found) $(grep -c '^unlisted$' /tmp/pydata-found)"; echo "numpy [$(grep '^numpy ' /tmp/pydata-found | cut -d' ' -f2 | xargs jq -r .version | sort -u | tr '\\n' ' ')]"; echo "python [$(grep -c '^python$' /tmp/pydata-found)]"; echo "pythons [$(cat "$PNPM_HOME"/global/v11/*/node_modules/@ai-ecoverse/wasix-python/package.json | jq -r .version | sort -u | tr '\\n' ' ')]"; echo "checked $((6 * 7))"`
    );
    await shows(page, 'checked 42');
    const text = await screen(page);
    assert.match(text, /unreadable 0 0/);
    assert.match(text, /numpy \[2\.5\.4-\d+ \]/);
    assert.match(text, /python \[0\]/);
    assert.ok(text.includes(`pythons [${python.offered} ]`), text);
    await shots(page, 'pydata-after');
  });

  test('on Python 3.15, numpy, pandas 3.0, matplotlib, pillow 13 and scipy import from /opt/slicc/pydata', async () => {
    await run(
      page,
      `clear; cd /home && echo ${Buffer.from(SCRIPT).toString('base64')} | base64 -d > /home/pydata.py && python3 /home/pydata.py; echo "pydata exit $((40 + $?))"`
    );
    await shows(page, 'pydata exit 4', RUN);
    const text = await screen(page);
    assert.match(text, /pydata exit 40/, text);
    assert.match(text, /python 3\.15/);
    assert.match(text, /numpy 2\.5\.4 True/);
    assert.match(text, /pandas 3\.0\.6/);
    assert.match(text, /matplotlib 3\.11\.2/);
    assert.match(text, /pillow 13\.0\.0/);
    assert.match(text, /scipy 1\.18\.1 True/);
    await color(page, 'light');
    await page.screenshot(new URL('pydata-terminal-light.png', page.dir));
  });

  const becomes = async (state) => {
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await page.until(
      (state) =>
        document
          .querySelector('slicc-app')
          .model.updates.packages()
          .find((item) => item.id === 'pydata').state === state,
      state
    );
    return row(page, 'pydata');
  };

  test('an install of the Python 3.14 data tools (2026.10.19), from before the receipt kept the lockfile, shows as outdated, with Update', async () => {
    const receipt = await file(page, RECEIPT, null);
    const { lock, ...old } = JSON.parse(receipt);
    assert.match(lock, /^[0-9a-f]{64}$/);
    await file(page, RECEIPT, JSON.stringify({ ...old, version: '2026.10.19' }));
    const outdated = await becomes('outdated');
    assert.equal(outdated.version, '2026.10.19');
    assert.deepEqual(outdated.actions, ['update', 'remove']);
    await file(page, RECEIPT, receipt);
    await becomes('installed');
  });

  test('an install with another lockfile under the same number shows that number once, with Update', async () => {
    const receipt = await file(page, RECEIPT, null);
    const shipped = await file(page, LOCK, null);
    const other = `${shipped}\n`;
    const lock = createHash('sha256').update(other).digest('hex');
    await file(page, LOCK, other);
    await file(page, RECEIPT, JSON.stringify({ ...JSON.parse(receipt), lock }));
    const outdated = await becomes('outdated');
    assert.equal(outdated.version, outdated.offered);
    assert.deepEqual(outdated.actions, ['update', 'remove']);
    await shots(page, 'pydata-same-number');
    const shown = await page.evaluate(
      () =>
        document
          .querySelector('slicc-app')
          .dock.content('updates')
          .shadowRoot.querySelector('li[data-id="pydata"]').textContent
    );
    assert.ok(shown.includes(outdated.version), shown);
    assert.doesNotMatch(shown, /→/);
    await file(page, LOCK, shipped);
    await file(page, RECEIPT, receipt);
    await becomes('installed');
  });

  test('without Python they warn, and they remove cleanly', async () => {
    await page.evaluate(() => {
      window.removed = undefined;
      document
        .querySelector('slicc-app')
        .model.updates.actPackage('python', 'remove')
        .then(
          () => 'ok',
          (error) => error.message
        )
        .then((result) => {
          window.removed = result;
        });
    });
    await page.until(
      () => !!document.querySelector('slicc-app').shadowRoot.querySelector('slicc-confirm')
    );
    await page.evaluate(() =>
      document
        .querySelector('slicc-app')
        .shadowRoot.querySelector('slicc-confirm')
        .renderRoot.querySelector('[data-action]')
        .click()
    );
    assert.equal(await page.within(REMOVE, () => window.removed), 'ok');
    assert.equal((await row(page, 'python')).state, 'available');
    const orphan = await row(page, 'pydata');
    assert.equal(orphan.state, 'installed');
    assert.deepEqual(orphan.warnings, [
      "Needs Python, which isn't installed. Install Python again to use it.",
    ]);
    await shots(page, 'pydata-without-python');

    assert.equal(await actPackage(page, 'pydata', 'remove'), 'ok');
    assert.equal((await row(page, 'pydata')).state, 'available');
    assert.equal(await exists(page, PTH), false);
    assert.equal(await exists(page, 'opt/slicc/pydata'), false);
    assert.equal(await exists(page, RECEIPT), false);
    assert.deepEqual(page.errors, []);
  });
});
