import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { boot, booted, eventually, installable, opfs, ready, run, shows, watch } from './bios.mjs';
import {
  AGENT_FILES,
  BASE_LOCK,
  bash,
  bootOlder,
  chrome,
  deploy,
  deployAgent,
  installedVersion,
  own,
  PENDING,
  read,
  row,
  SHIPPED,
  version,
} from './update-fixture.mjs';

async function newerTool(page) {
  const tools = JSON.parse(
    await readFile(new URL('../../src/packages/tools.json', import.meta.url), 'utf8')
  );
  const rows = await page.evaluate(() =>
    document
      .querySelector('slicc-app')
      .model.updates.packages()
      .map(({ id, version }) => [id, version])
  );
  const installed = new Map(rows);
  return (url) =>
    Object.entries(tools).some(([name, { id }]) => {
      const start = `https://registry.npmjs.org/${name}/-/${name.split('/')[1]}-`;
      return url.startsWith(start) && url !== `${start}${installed.get(`tools:${id}`)}.tgz`;
    });
}

async function updated(page) {
  deploy();
  chrome.cdn.requests.length = 0;
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await page.until(() =>
    /ready|failed/.test(
      document
        .querySelector('slicc-app')
        .model.updates.list()
        .find((item) => item.id === 'bios').state
    )
  );
  const bios = await row(page, 'bios');
  assert.equal(bios.state, 'ready', bios.error);
}

async function reload(page) {
  await page.evaluate(() => document.querySelector('slicc-app').show('updates'));
  await page.until(
    () =>
      !!document
        .querySelector('slicc-app')
        .dock.content('updates')
        ?.shadowRoot?.querySelector('article[data-id="bios"] swc-button[data-action="reload"]')
  );
  await page.screenshot(new URL('updates-panel.png', page.dir));
  await page.evaluate(() => {
    window.stale = true;
    document
      .querySelector('slicc-app')
      .dock.content('updates')
      .shadowRoot.querySelector('article[data-id="bios"] swc-button[data-action="reload"]')
      .click();
  });
  await page.until(() => !window.stale && location.pathname === '/os/');
  await ready(page);
}

test('pins the same packages in the bootstrap and the pnpm lockfile', async () => {
  const source = (file) => readFile(new URL(`../../src/packages/${file}`, import.meta.url), 'utf8');
  const lock = JSON.parse(await source('package-lock.json')).packages;
  const manifest = JSON.parse(await source('package.json')).dependencies;
  const yaml = await source('pnpm-lock.yaml');
  const importer = yaml.match(/(?:^|\n) {2}\.:\n {4}dependencies:\n((?: {6}[^\n]*\n)+)/)?.[1];
  assert.ok(importer, 'the root pnpm importer contains the base dependencies');
  assert.deepEqual(lock[''].dependencies, manifest);
  for (const [installed, spec] of Object.entries(manifest)) {
    const entry = lock['node_modules/' + installed];
    assert.ok(entry, installed + ' must be in the bootstrap lock');
    if (!spec.startsWith('npm:')) continue;
    const resolved = entry.name + '@' + entry.version;
    assert.equal(spec, 'npm:' + resolved);
    assert.ok(
      importer.includes(
        `      '${installed}':\n        specifier: ${spec}\n        version: '${resolved}'\n`
      ),
      installed + ' must resolve to the same physical package in pnpm'
    );
  }
  const npm = Object.entries(lock)
    .filter(([path]) => path)
    .map(
      ([path, entry]) =>
        (entry.name ?? path.split('node_modules/').at(-1)) +
        '@' +
        entry.version +
        ' ' +
        entry.integrity
    );
  const pnpm = [...yaml.matchAll(/^ {2}'?(\S+?)'?:\n {4}resolution: \{integrity: (\S+)\}/gm)].map(
    ([, id, integrity]) => `${id} ${integrity}`
  );
  assert.ok(npm.length >= 7, `${npm.length} packages`);
  assert.deepEqual(npm.sort(), pnpm.sort());
});

test('updates a running install from a bumped lockfile', async (t) => {
  const page = await chrome.page(t);
  await bootOlder(page);
  await run(page, 'session=kept; mkdir work; echo draft > work/notes.txt; echo ok"k"');
  await shows(page, 'okk');

  await t.test('installs the new version in place while the shell keeps running', async () => {
    await updated(page);
    const bios = await row(page, 'bios');
    assert.deepEqual(
      [bios.log, bios.actions, bios.from],
      [`@ai-ecoverse/wasm-bash 5.3.0-13 → ${SHIPPED}`, ['reload'], bios.to]
    );
    await page.until(
      () =>
        document.querySelector('slicc-app').model.updates.ready() &&
        !document.querySelector('slicc-app').dock.api.getPanel('updates')
    );
    assert.match(
      await page.evaluate(
        () => document.querySelector('slicc-app').shadowRoot.querySelector('#updates')?.textContent
      ),
      /Update ready|Updating \d/
    );
    assert.equal(await version(page), SHIPPED);
    assert.equal(
      await read(page, 'var/lib/slicc/pnpm-lock.yaml'),
      await readFile(new URL('../../src/packages/pnpm-lock.yaml', import.meta.url), 'utf8')
    );
    assert.deepEqual(
      [
        ...new Set(
          chrome.cdn.requests.filter((url) => url.includes('/wasm-bash/') && url.endsWith('.tgz'))
        ),
      ],
      [`https://registry.npmjs.org/@ai-ecoverse/wasm-bash/-/wasm-bash-${SHIPPED}.tgz`]
    );
    assert.deepEqual(
      (await opfs(page)).filter(
        (path) => path.includes('slicc-ortllama') || path.includes('onnxruntime-web')
      ),
      []
    );
    assert.deepEqual(
      chrome.cdn.requests.filter((url) => /slicc-ortllama|onnxruntime-web/.test(url)),
      []
    );
    await page.screenshot(new URL('updated.png', page.dir));

    await run(
      page,
      `echo "$session $(bash -c 'head -3 /${bash}/package.json' | tail -1 | tr -d ' ')"`
    );
    await shows(page, `kept "version":"${SHIPPED}",`);
  });

  await t.test('keeps what the shell wrote across the update', async () => {
    assert.equal(await read(page, 'home/work/notes.txt'), 'draft\n');
  });

  await t.test(
    'reloads onto the new version through the BIOS, and downloads nothing again; only a base tool npm has a newer release of may come',
    async () => {
      const newer = await newerTool(page);
      chrome.cdn.requests.length = 0;
      const bios = await watch(page);
      await reload(page);
      await eventually(() => assert.deepEqual(bios.states(), booted));
      assert.equal(bios.texts('packages').at(-1), `0/${installable} downloaded from npm, 0B`);
      assert.deepEqual(
        chrome.cdn.requests.filter((url) => url.endsWith('.tgz') && !newer(url)),
        []
      );
      assert.equal(await version(page), SHIPPED);
      assert.equal((await row(page, 'bios')).state, 'current');
      await run(page, 'cat work/notes.txt');
      await shows(page, 'draft');
      assert.deepEqual(page.errors, []);
    }
  );
});

test('an /opt/agent installed without a workspace file updates to a pruned one', async (t) => {
  const page = await chrome.page(t);
  const manifest = '{"name":"slicc-bios-agent","private":true,"dependencies":{"is-odd":"3.0.1"}}';
  const deploy = (lock, workspace) => {
    chrome.overrides.set('/packages/agent/package.json', manifest);
    chrome.overrides.set('/packages/agent/pnpm-lock.yaml', lock);
    chrome.overrides.set('/packages/agent/pnpm-workspace.yaml', workspace);
  };
  const plain = "minimumReleaseAgeExclude:\n  - '@ai-ecoverse/*'\n";
  const agentRow = () =>
    page.evaluate(() =>
      document
        .querySelector('slicc-app')
        .model.updates.list()
        .find((item) => item.id === 'agent')
    );
  deploy(
    "lockfileVersion: '9.0'\n\nsettings:\n  autoInstallPeers: true\n  excludeLinksFromLockfile: false\n\nimporters:\n\n  .:\n    dependencies:\n      is-odd:\n        specifier: 3.0.1\n        version: 3.0.1\n\npackages:\n\n  is-number@6.0.0:\n    resolution: {integrity: sha512-Wu1VHeILBK8KAWJUAiSZQX94GmOE45Rg6/538fKwiloUu21KncEkYGPqob2oSZ5mUT73vLGrHQjKw3KMPwfDzg==}\n    engines: {node: '>=0.10.0'}\n\n  is-odd@3.0.1:\n    resolution: {integrity: sha512-CQpnWPrDwmP1+SMHXZhtLtJv90yiyVfluGsX5iNCVkrhQtU3TQHsUWPG9wkdk9Lgd5yNpAg9jQEo90CBaXgWMA==}\n    engines: {node: '>=4'}\n\nsnapshots:\n\n  is-number@6.0.0: {}\n\n  is-odd@3.0.1:\n    dependencies:\n      is-number: 6.0.0\n",
    plain
  );
  await boot(page);
  await page.until(() =>
    document
      .querySelector('slicc-app')
      .model.updates.list()
      .some((item) => item.id === 'agent' && item.state === 'installed')
  );
  const installed = (await opfs(page)).filter((path) => path.startsWith('opt/agent/'));
  assert.ok(installed.some((path) => path.includes('/is-number/package.json')));
  await page.evaluate(async () => {
    const root = await navigator.storage.getDirectory();
    const opt = await (await root.getDirectoryHandle('opt')).getDirectoryHandle('agent');
    await opt.removeEntry('pnpm-workspace.yaml');
  });

  deploy(
    "lockfileVersion: '9.0'\n\nsettings:\n  autoInstallPeers: true\n  excludeLinksFromLockfile: false\n\noverrides:\n  is-number: '-'\n\nimporters:\n\n  .:\n    dependencies:\n      is-odd:\n        specifier: 3.0.1\n        version: 3.0.1\n\npackages:\n\n  is-odd@3.0.1:\n    resolution: {integrity: sha512-CQpnWPrDwmP1+SMHXZhtLtJv90yiyVfluGsX5iNCVkrhQtU3TQHsUWPG9wkdk9Lgd5yNpAg9jQEo90CBaXgWMA==}\n    engines: {node: '>=4'}\n\nsnapshots:\n\n  is-odd@3.0.1: {}\n",
    `${plain}overrides:\n  is-number: '-'\n`
  );
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await page.within(5 * 60 * 1000, async () => {
    const root = await navigator.storage.getDirectory();
    try {
      const lib = await (
        await (
          await (await root.getDirectoryHandle('var')).getDirectoryHandle('lib')
        ).getDirectoryHandle('slicc')
      ).getDirectoryHandle('agent');
      return (await (await (await lib.getFileHandle('pnpm-lock.yaml')).getFile()).text()).includes(
        'overrides:'
      );
    } catch {
      return false;
    }
  });
  const row = await agentRow();
  assert.notEqual(row.state, 'failed', row.error);
  assert.match(await read(page, 'opt/agent/pnpm-workspace.yaml'), /is-number: '-'/);
  const pruned = (await opfs(page)).filter((path) => path.startsWith('opt/agent/'));
  assert.ok(pruned.some((path) => path.includes('/is-odd/package.json')));
  assert.ok(!pruned.some((path) => path.includes('/is-number/package.json')), pruned.join('\n'));
  assert.deepEqual(page.errors, []);
});

test('a Remove refused because an install in /opt/agent is still pending leaves a working Retry: the package rows say why and offer only Retry, the Agent row fails with Retry, and that Retry finishes the install', async (t) => {
  t.after(() => {
    for (const file of AGENT_FILES) chrome.overrides.delete(`/packages/agent/${file}`);
  });
  const page = await chrome.page(t);
  deployAgent({ '@types/ms': '2.1.0' }, BASE_LOCK);
  await page.goto('/#users=off');
  await ready(page);
  await page.until(() =>
    document
      .querySelector('slicc-app')
      .model.updates.list()
      .some((item) => item.id === 'agent' && item.state === 'installed')
  );
  const id = 'user:agent:@types/semver';
  const user = `${JSON.stringify({ add: { '@types/semver': { spec: '7.7.1', field: 'dependencies' } }, pin: {} })}\n`;
  const marker = `${JSON.stringify({ layer: { add: {}, pin: {} } })}\n`;
  await page.evaluate(
    async ([user, marker]) => {
      let dir = await navigator.storage.getDirectory();
      for (const part of ['var', 'lib', 'slicc', 'agent']) dir = await dir.getDirectoryHandle(part);
      for (const [name, text] of [
        ['installing', marker],
        ['user.json', user],
      ]) {
        const writable = await (await dir.getFileHandle(name, { create: true })).createWritable();
        await writable.write(text);
        await writable.close();
      }
    },
    [user, marker]
  );
  assert.deepEqual(await own(page), []);
  const refused = async (what) => {
    await page.evaluate(
      (id) => document.querySelector('slicc-app').model.updates.actPackage(id, 'remove'),
      id
    );
    assert.deepEqual(
      await own(page),
      [
        {
          id,
          state: 'failed',
          version: '7.7.1',
          pin: { base: null, range: '7.7.1', project: '/opt/agent' },
          actions: ['retry'],
          error: PENDING,
        },
      ],
      what
    );
    const agent = await row(page, 'agent');
    assert.deepEqual(
      [agent.state, agent.error, agent.actions],
      ['failed', PENDING, ['retry']],
      what
    );
    assert.deepEqual(
      [
        await read(page, 'var/lib/slicc/agent/user.json'),
        await read(page, 'var/lib/slicc/agent/installing'),
      ],
      [user, marker],
      what
    );
  };
  await refused('a Remove for a row that was never listed');
  await refused('a Remove for the listed row, as a click that raced the pending install');
  await page.evaluate(() =>
    document.querySelector('slicc-app').model.updates.act('agent', 'retry')
  );
  await page.within(5 * 60 * 1000, async () => {
    let dir = await navigator.storage.getDirectory();
    for (const part of ['var', 'lib', 'slicc', 'agent']) dir = await dir.getDirectoryHandle(part);
    try {
      await dir.getFileHandle('installing');
      return false;
    } catch (error) {
      return error.name === 'NotFoundError';
    }
  });
  const agent = await row(page, 'agent');
  assert.notEqual(agent.state, 'failed', agent.error);
  assert.deepEqual(await own(page), []);
  assert.deepEqual(JSON.parse(await read(page, 'var/lib/slicc/agent/user.json')), {
    add: {},
    pin: {},
  });
  assert.equal(await installedVersion(page, '@types/ms'), '2.1.0');
  assert.deepEqual(page.errors, []);
});
