import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BETAS } from '../../src/seed/beta.js';
import { BETA, CERTIFIED, INSTALLED, marked, NAME, seven } from './beta-drop-fixture.mjs';

test('a beta that fails to install or to validate falls back to the certified lock, and its failure keeps the beta’s reason and says the agent went back to certified only when /opt/agent has the certified pin that install applied', async (t) => {
  const pnpmError = (message, to) => Object.assign(new Error(message), { log: `${message}\n`, to });
  const NOT_FOUND = `ERR_PNPM_FETCH_404  GET https://registry.npmjs.org/${NAME}/-/slicc-agent-${BETA}.tgz: Not Found - 404`;
  const BETA_FAILS = pnpmError(
    `${NOT_FOUND}\n\nThis error happened while installing a direct dependency of /opt/agent`,
    BETA
  );
  const SAVED = JSON.stringify({
    add: {},
    pin: { [NAME]: { spec: '8.8.2', field: 'dependencies', base: CERTIFIED } },
  });
  const failed = (problem) => `Couldn’t install the agent’s beta ${BETA} (${problem}).`;
  const fellBack = async (world) => {
    const error = await world.check().then(
      () => null,
      (thrown) => thrown
    );
    assert.deepEqual(world.installs, [
      { beta: true, record: true, drops: [] },
      { beta: false, record: false, drops: [] },
    ]);
    assert.equal(world.storage.getItem(BETAS), null);
    assert.deepEqual(world.drops(), []);
    assert.deepEqual(world.restarts, []);
    return error;
  };
  const rows = [
    {
      name: 'confirmed: the beta’s pnpm fails, /opt/agent then has certified 8.8.3, and the message stays as it was',
      set: (world) => {
        world.betaFails = BETA_FAILS;
      },
      problem: NOT_FOUND,
      has: CERTIFIED,
      back: `SLICC went back to certified ${CERTIFIED}.`,
    },
    {
      name: 'a user’s saved pin (kernel users report or off, where /opt/agent’s layer applies): the beta’s validation finds 8.8.2, the certified install keeps that pin, so the message names 8.8.2, not certified 8.8.3',
      set: (world) => {
        world.saved = SAVED;
      },
      problem: '/opt/agent has 8.8.2 instead',
      has: '8.8.2',
      back: `SLICC installed its certified lock, but /opt/agent has 8.8.2 instead of ${CERTIFIED}.`,
    },
    {
      name: 'no agent: the certified install leaves /opt/agent without an agent, so the message says so',
      set: (world) => {
        world.betaFails = BETA_FAILS;
        world.pinned = 'none';
      },
      problem: NOT_FOUND,
      has: null,
      back: `SLICC installed its certified lock, but /opt/agent has no agent instead of ${CERTIFIED}.`,
    },
    {
      name: 'a changed certified pin: seven deploys 8.8.4 while the beta installs, the certified install applies 8.8.4, so the message names 8.8.4, not the record’s 8.8.3',
      set: (world) => {
        world.betaFails = BETA_FAILS;
        world.duringBeta = () => world.deploy('8.8.4');
      },
      problem: NOT_FOUND,
      has: '8.8.4',
      back: 'SLICC went back to certified 8.8.4.',
    },
  ];
  for (const { name, set, problem, has, back } of rows) {
    await t.test(name, async (t) => {
      const world = await seven(t);
      set(world);
      const error = await fellBack(world);
      assert.deepEqual(
        { message: error?.message, plain: error?.plain },
        { message: problem, plain: `${failed(problem)} ${back}` }
      );
      assert.equal(JSON.parse(world.files[INSTALLED] ?? '{}').version ?? null, has);
      assert.deepEqual(marked(world), { beta: null, warning: null });
    });
  }

  await t.test(
    'the certified install fails too: its own error is what fails the check, and nothing says the agent went back',
    async (t) => {
      const world = await seven(t);
      world.betaFails = BETA_FAILS;
      world.fails = pnpmError(
        'ERR_PNPM_META_FETCH_FAIL  GET https://registry.npmjs.org/@ai-ecoverse%2Fslicc-agent: offline',
        CERTIFIED
      );
      const error = await fellBack(world);
      assert.equal(error, world.fails);
      assert.equal(error.plain, undefined);
    }
  );
});
