import assert from 'node:assert/strict';
import { test } from 'node:test';
import { memoryRoot } from '@ai-ecoverse/slicc-kernel/node';
import { write } from '../../src/seed/update.js';
import {
  BETA,
  CERTIFIED,
  INSTALLED,
  integrity,
  lockOf,
  NAME,
  seven,
} from './beta-drop-fixture.mjs';
import { fakeNpm } from './npm-fixture.mjs';

const reason =
  'a skill folder with more than 500 files or 8 MiB can be left out of the prompt; the next version fixes it';

function registry(latest, reasons = {}) {
  const asked = [];
  return {
    asked,
    fetcher: async (url) => {
      asked.push(url);
      const version = url.endsWith('/latest') ? latest : url.split('/').at(-1);
      return Response.json({ name: NAME, version, deprecated: reasons[version] });
    },
  };
}

test('Developer mode does not offer a deprecated latest release and does not search for another', async (t) => {
  const npm = registry(BETA, { [BETA]: 'use the next release' });
  const world = await seven(t, { kept: new Map(), kernel: {}, fetcher: npm.fetcher });
  await world.betas.set(true);
  const row = world.updates.get('agent');
  assert.deepEqual(row.npm, {
    state: 'not-offered',
    latest: BETA,
    reason: `slicc-agent ${BETA} is deprecated on npm: use the next release`,
  });
  assert.ok(!row.actions.includes('install-beta'));
  assert.deepEqual(npm.asked, [`https://registry.npmjs.org/${NAME}/latest`]);
});

test('npm metadata for a different version cannot mark the installed agent beta deprecated', async (t) => {
  let manifest;
  const world = await seven(t, { kernel: {}, fetcher: async () => Response.json(manifest) });
  for (const version of [undefined, CERTIFIED]) {
    manifest = { name: NAME, version };
    await world.betas.set(true);
    const row = world.updates.get('agent');
    if (!version) {
      assert.equal(row.npm.state, 'failed');
      assert.match(row.npm.reason, /npm gave no version/);
    } else assert.deepEqual(row.npm, { state: 'current', latest: CERTIFIED });
    assert.equal(row.error, null);
  }
  assert.deepEqual([world.installs, world.restarts], [[], []]);
});

test('an unavailable running beta manifest clears its warning and does not hide a newer offer', async (t) => {
  const latest = '8.99.1';
  const tarball = integrity(latest);
  const answers = new Map();
  const npm = fakeNpm(
    [
      { name: NAME, version: BETA, deprecated: 'no longer supported' },
      {
        name: NAME,
        version: latest,
        served: tarball,
        subject: tarball,
        built: { repository: 'ai-ecoverse/slicc-agent', path: '.github/workflows/ci.yml' },
      },
    ],
    { answers }
  );
  const root = memoryRoot();
  t.mock.getter(globalThis, 'navigator', () => ({
    storage: { getDirectory: async () => root },
    locks: { request: (_name, run) => run() },
  }));
  const kernel = {
    run: async (_argv, { cwd }) => {
      await write(root, `${cwd.slice(1)}/pnpm-lock.yaml`, lockOf(latest));
      return { status: 0 };
    },
  };
  const world = await seven(t, { root, kernel, certs: async () => ({}), fetcher: npm.fetcher });
  await world.betas.set(true);
  assert.match(world.updates.get('agent').error, /no longer supported/);
  answers.set(`https://registry.npmjs.org/${NAME}/${BETA}`, [404]);
  await world.betas.check();
  const row = world.updates.get('agent');
  assert.equal(row.error, null);
  assert.deepEqual([row.npm.state, row.npm.latest], ['offered', latest]);
  assert.ok(row.actions.includes('install-beta'));
  assert.deepEqual([world.installs, world.restarts], [[], []]);
});

for (const latest of [BETA, CERTIFIED]) {
  test(`a deprecated running beta stays installed when npm’s latest is ${latest}`, async (t) => {
    const reasons = { [BETA]: 'no longer supported' };
    const npm = registry(latest, reasons);
    const world = await seven(t, { kernel: {}, fetcher: npm.fetcher });
    await world.betas.set(true);
    const row = world.updates.get('agent');
    assert.equal(row.npm.state, latest === BETA ? 'not-offered' : 'current');
    assert.equal(
      row.error,
      `slicc-agent ${BETA} is deprecated on npm: no longer supported. Choose Back to certified to return to SLICC’s own version.`
    );
    assert.ok(row.actions.includes('back-to-certified'));
    assert.equal(JSON.parse(world.files[INSTALLED]).version, BETA);
    assert.deepEqual([world.installs, world.restarts], [[], []]);
    assert.deepEqual(
      npm.asked.map((url) => url.split('/').at(-1)),
      latest === BETA ? ['latest'] : ['latest', BETA]
    );
    delete reasons[BETA];
    await world.betas.check();
    assert.equal(world.updates.get('agent').error, null);
  });
}

for (const version of ['10.6.7', '10.6.8']) {
  test(`Developer mode does not offer slicc-agent ${version} or look for an older release`, async (t) => {
    const npm = registry(version);
    const world = await seven(t, { kept: new Map(), kernel: {}, fetcher: npm.fetcher });
    await world.betas.set(true);
    const row = world.updates.get('agent');
    assert.deepEqual(row.npm, { state: 'not-offered', latest: version, reason });
    assert.ok(!row.actions.includes('install-beta'));
    await assert.rejects(world.betas.install(), /There is no beta to install/);
    assert.deepEqual(npm.asked, [`https://registry.npmjs.org/${NAME}/latest`]);
    assert.deepEqual(world.installs, []);
  });
}

test('an already installed withheld beta stays installed and its row says how to switch back, even after latest moves', async (t) => {
  const world = await seven(t, {
    beta: '10.6.7',
    kernel: {},
    fetcher: registry(CERTIFIED).fetcher,
  });
  await world.betas.set(true);
  const row = world.updates.get('agent');
  assert.equal(row.npm.state, 'current');
  assert.equal(
    row.error,
    `Beta 10.6.7: ${reason}. Choose Back to certified to return to SLICC’s own version.`
  );
  assert.ok(row.actions.includes('back-to-certified'));
  assert.equal(JSON.parse(world.files[INSTALLED]).version, '10.6.7');
  assert.deepEqual([world.installs, world.restarts], [[], []]);
});
