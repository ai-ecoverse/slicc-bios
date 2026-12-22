import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CERTIFIED, INSTALLED, NAME, seven } from './beta-drop-fixture.mjs';

const reason =
  'a skill folder with more than 500 files or 8 MiB can be left out of the prompt; the next version fixes it';

function registry(version) {
  const asked = [];
  return {
    asked,
    fetcher: async (url) => {
      asked.push(url);
      return Response.json({ name: NAME, version });
    },
  };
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
