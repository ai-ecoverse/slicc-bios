import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BETAS } from '../../src/seed/beta.js';
import {
  APPLIED,
  BETA,
  CERTIFIED,
  INSTALLED,
  lockOf,
  manifestOf,
  marked,
  RECEIPT,
  recordOf,
  seven,
} from './beta-drop-fixture.mjs';

const UNSWITCHED =
  'If Install / Update offers Restart agent, the running agent started before this install and isn’t replaced until you restart it or reload.';

test('a changed certified lock drops the beta at once, and only an install that succeeds says the certified agent is installed, without saying the running agent was replaced or restarting it', async (t) => {
  await t.test(
    'replaced: no notice until the certified install is done, then "Certified agent 8.8.4 installed", the beta unmarked, and Restart agent left to the user',
    async (t) => {
      const world = await seven(t);
      assert.deepEqual(marked(world), {
        beta: { version: BETA, certified: CERTIFIED },
        warning: 'The agent runs a beta',
      });
      world.deploy('8.8.4');
      await world.check();
      assert.deepEqual(world.installs, [{ beta: false, record: false, drops: [] }]);
      assert.deepEqual(
        world.drops().map(({ title, body, tone }) => ({ title, body, tone })),
        [
          {
            title: 'Certified agent 8.8.4 installed',
            body: `SLICC updated its certified agent to 8.8.4, so it removed the beta ${BETA}. Install the beta again from Install / Update. ${UNSWITCHED}`,
            tone: 'info',
          },
        ]
      );
      assert.deepEqual(marked(world), { beta: null, warning: null });
      assert.deepEqual(world.updates.get('agent').actions, ['restart-agent']);
      assert.deepEqual(world.restarts, []);
      assert.equal(world.storage.getItem(BETAS), null);
    }
  );

  await t.test(
    'caught up to the beta’s own version string: "Certified agent 8.99.0 installed" says the beta is no longer needed, not that the running agent is now certified',
    async (t) => {
      const world = await seven(t);
      world.deploy(BETA);
      await world.check();
      assert.deepEqual(world.installs, [{ beta: false, record: false, drops: [] }]);
      assert.deepEqual(
        world.drops().map(({ id, title, body }) => ({ id: id.split(':')[1], title, body })),
        [
          {
            id: 'caught-up',
            title: `Certified agent ${BETA} installed`,
            body: `SLICC now ships certified slicc-agent ${BETA}, so the beta ${BETA} is no longer needed. ${UNSWITCHED}`,
          },
        ]
      );
      assert.deepEqual(world.restarts, []);
    }
  );

  await t.test(
    'failed: the certified install fails offline, so no notice says the agent went back and the beta stays marked, but its record is gone, so Retry installs the certified agent and only then says so, once',
    async (t) => {
      const world = await seven(t);
      world.deploy('8.8.4');
      world.fails = new Error('ERR_PNPM_META_FETCH_FAIL GET https://registry.npmjs.org/: offline');
      await assert.rejects(world.check(), world.fails);
      assert.deepEqual(world.drops(), []);
      assert.deepEqual(marked(world), {
        beta: { version: BETA, certified: CERTIFIED },
        warning: 'The agent runs a beta',
      });
      assert.equal(world.storage.getItem(BETAS), null);
      world.fails = null;
      await world.check();
      assert.deepEqual(world.installs, [
        { beta: false, record: false, drops: [] },
        { beta: false, record: false, drops: [] },
      ]);
      assert.deepEqual(
        world.drops().map(({ title }) => title),
        ['Certified agent 8.8.4 installed']
      );
      assert.deepEqual(marked(world), { beta: null, warning: null });
      await world.check();
      assert.equal(world.drops().length, 1);
      assert.deepEqual(world.restarts, []);
    }
  );

  await t.test(
    'failed in the open owner tab: the check that follows keeps the Beta mark and warning, Back to certified installs nothing and fails with the row’s own failure while the row keeps Retry, and the owner’s Retry installs the certified agent and only then says so, without a restart',
    async (t) => {
      const world = await seven(t);
      world.deploy('8.8.4');
      const offline =
        'ERR_PNPM_META_FETCH_FAIL  GET https://registry.npmjs.org/@ai-ecoverse%2Fslicc-agent: offline';
      world.fails = Object.assign(new Error(offline), { log: `${offline}\n`, to: '8.8.4' });
      await world.offer();
      await world.betas.check();
      const failure =
        "Couldn't download the agent 8.8.4: the registry wasn't reachable. Retry, or check the network.";
      const failed = {
        row: { state: 'failed', error: failure, actions: ['retry', 'back-to-certified'] },
        beta: { version: BETA, certified: CERTIFIED },
        warning: 'The agent runs a beta',
        disk: BETA,
        drops: [],
        installs: 1,
        restarts: [],
      };
      const seen = () => {
        const { state, error, actions } = world.updates.get('agent');
        return {
          row: { state, error, actions },
          ...marked(world),
          disk: JSON.parse(world.files[INSTALLED]).version,
          drops: world.drops(),
          installs: world.installs.length,
          restarts: world.restarts,
        };
      };
      assert.deepEqual(seen(), failed);
      const refused = `SLICC already dropped the beta ${BETA} and installs its certified lock instead. ${failure}`;
      await assert.rejects(world.updates.act('agent', 'back-to-certified'), { message: refused });
      await assert.rejects(world.press(`beta:agent:${BETA}`), { message: refused });
      await world.betas.check();
      assert.deepEqual(seen(), failed);
      world.fails = null;
      await world.updates.act('agent', 'retry');
      assert.deepEqual(world.installs, [
        { beta: false, record: false, drops: [] },
        { beta: false, record: false, drops: [] },
      ]);
      assert.deepEqual(
        world.drops().map(({ title }) => title),
        ['Certified agent 8.8.4 installed']
      );
      assert.deepEqual(marked(world), { beta: null, warning: null });
      assert.equal(JSON.parse(world.files[INSTALLED]).version, '8.8.4');
      assert.deepEqual(world.updates.get('agent').actions, ['restart-agent']);
      await world.betas.check();
      assert.equal(world.drops().length, 1);
      assert.deepEqual(marked(world), { beta: null, warning: null });
      assert.deepEqual(world.restarts, []);
    }
  );

  await t.test(
    'failed, then a new model over the same storage and disk, as after a reload: no beta record is left, and while the install receipt keeps the beta’s manifest and lock, its check installs the certified deployment, and when that fails the row’s Retry does',
    async (t) => {
      const world = await seven(t);
      world.deploy('8.8.4');
      const offline =
        'ERR_PNPM_META_FETCH_FAIL  GET https://registry.npmjs.org/@ai-ecoverse%2Fslicc-agent: offline';
      world.fails = Object.assign(new Error(offline), { log: `${offline}\n`, to: '8.8.4' });
      await world.offer();
      await world.betas.check();
      assert.equal(world.storage.getItem(BETAS), null);
      const again = await seven(t, world);
      const disk = () => ({
        manifest: again.files[APPLIED],
        lock: again.files[RECEIPT],
        installed: JSON.parse(again.files[INSTALLED]).version,
      });
      const old = { manifest: manifestOf(BETA), lock: lockOf(BETA), installed: BETA };
      const sources = () => again.installs.map(({ beta, record }) => ({ beta, record }));
      const certified = { beta: false, record: false };
      assert.deepEqual(disk(), old);
      again.fails = world.fails;
      await again.offer();
      await again.betas.check();
      assert.equal(again.updates.get('agent').state, 'failed');
      assert.ok(again.updates.get('agent').actions.includes('retry'));
      assert.deepEqual(sources(), [certified]);
      assert.deepEqual(disk(), old);
      again.fails = null;
      await again.updates.act('agent', 'retry');
      assert.deepEqual(sources(), [certified, certified]);
      assert.deepEqual(disk(), {
        manifest: manifestOf('8.8.4'),
        lock: lockOf('8.8.4'),
        installed: '8.8.4',
      });
      assert.equal(again.storage.getItem(BETAS), null);
    }
  );

  await t.test(
    'Back to certified while the certified install is still running installs nothing more, says the beta was dropped, and the beta stays marked until that install succeeds',
    async (t) => {
      const world = await seven(t);
      world.deploy('8.8.4');
      let pressed = null;
      let during = null;
      world.during = () => {
        world.during = null;
        pressed = world.press(`beta:agent:${BETA}`).then(
          () => null,
          (error) => error.message
        );
        during = marked(world);
      };
      await world.check();
      assert.equal(
        await pressed,
        `SLICC already dropped the beta ${BETA} and installs its certified lock instead.`
      );
      assert.deepEqual(during, {
        beta: { version: BETA, certified: CERTIFIED },
        warning: 'The agent runs a beta',
      });
      assert.deepEqual(world.installs, [{ beta: false, record: false, drops: [] }]);
      assert.deepEqual(
        world.drops().map(({ title }) => title),
        ['Certified agent 8.8.4 installed']
      );
      assert.deepEqual(marked(world), { beta: null, warning: null });
      assert.deepEqual(world.restarts, []);
    }
  );

  await t.test(
    'unconfirmed: when /opt/agent doesn’t have the certified pin after the install (a user’s pin, or no agent at all), the notice doesn’t say the certified agent is installed',
    async (t) => {
      for (const [pinned, has] of [
        ['8.8.2', '8.8.2'],
        ['none', 'no agent'],
      ]) {
        const world = await seven(t);
        world.deploy('8.8.4');
        world.pinned = pinned;
        await world.check();
        assert.deepEqual(
          world.drops().map(({ id, title, body }) => ({ id: id.split(':')[1], title, body })),
          [
            {
              id: 'removed',
              title: `SLICC removed the beta ${BETA}`,
              body: `SLICC installed its certified lock, but /opt/agent has ${has} instead of 8.8.4. ${UNSWITCHED}`,
            },
          ]
        );
      }
    }
  );

  await t.test(
    'a drop still waiting for its install is forgotten once a new beta installs, and Back to certified then installs the certified agent and restarts once, as before, with no notice about the old beta',
    async (t) => {
      const world = await seven(t);
      world.deploy('8.8.4');
      world.fails = new Error('offline');
      await assert.rejects(world.check(), world.fails);
      world.fails = null;
      world.storage.setItem(BETAS, JSON.stringify(await recordOf('8.99.1', lockOf('8.8.4'))));
      await world.check();
      assert.deepEqual(world.installs.at(-1), { beta: true, record: true, drops: [] });
      assert.equal(JSON.parse(world.files[INSTALLED]).version, '8.99.1');
      assert.deepEqual(world.drops(), []);
      await world.betas.leave();
      assert.deepEqual(world.installs.at(-1), { beta: false, record: false, drops: [] });
      assert.deepEqual(world.drops(), []);
      assert.deepEqual(world.restarts, ['ready']);
      assert.equal(world.storage.getItem(BETAS), null);
    }
  );
});
