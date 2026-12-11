import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BETAS, createBetas, digest } from '../../src/seed/beta.js';
import { merge, readLayer, settle } from '../../src/seed/layer.js';
import { createUpdates } from '../../src/seed/updates.js';

const NAME = '@ai-ecoverse/slicc-agent';
const FROM = 'https://seven.invalid/packages/agent/';
const CERTIFIED = '8.8.3';
const BETA = '8.99.0';
const INSTALLED = `opt/agent/node_modules/${NAME}/package.json`;
const RECEIPT = 'var/lib/slicc/agent/pnpm-lock.yaml';
const APPLIED = 'var/lib/slicc/agent/package.json';
const UNSWITCHED =
  'If Install / Update offers Restart agent, the running agent started before this install and isn’t replaced until you restart it or reload.';
const DROPS = /^beta:(replaced|caught-up|removed):/;
const FETCH = globalThis.fetch;

const integrity = (version) => `sha512-${Buffer.from(`slicc-agent ${version}`).toString('base64')}`;
const lockOf = (version) =>
  `lockfileVersion: '9.0'\n\npackages:\n\n  '${NAME}@${version}':\n    resolution: {integrity: ${integrity(version)}}\n`;
const manifestOf = (version) =>
  `${JSON.stringify({ name: 'slicc-bios-agent', private: true, dependencies: { [NAME]: version } }, null, 2)}\n`;

function directory(files) {
  const missing = (path) => new DOMException(`${path} isn't there`, 'NotFoundError');
  const handle = (path) => ({
    async getDirectoryHandle(name) {
      const dir = path ? `${path}/${name}` : name;
      if (!Object.keys(files).some((file) => file.startsWith(`${dir}/`))) throw missing(dir);
      return handle(dir);
    },
    async getFileHandle(name) {
      const file = path ? `${path}/${name}` : name;
      if (!Object.hasOwn(files, file)) throw missing(file);
      return { getFile: async () => ({ text: async () => files[file] }) };
    },
  });
  return handle('');
}

async function recordOf(version, deployed) {
  return {
    agent: {
      name: NAME,
      version,
      integrity: integrity(version),
      manifest: manifestOf(version),
      lock: lockOf(version),
      deployment: await digest(deployed),
      certified: CERTIFIED,
      at: 0,
    },
  };
}

async function seven(t, before) {
  const deployed = before?.deployed ?? {
    manifest: manifestOf(CERTIFIED),
    lock: lockOf(CERTIFIED),
  };
  const files = before?.files ?? {
    [APPLIED]: manifestOf(BETA),
    [RECEIPT]: lockOf(BETA),
    [INSTALLED]: JSON.stringify({ name: NAME, version: BETA }),
  };
  const kept =
    before?.kept ?? new Map([[BETAS, JSON.stringify(await recordOf(BETA, deployed.lock))]]);
  const storage = {
    getItem: (key) => kept.get(key) ?? null,
    setItem: (key, value) => kept.set(key, String(value)),
    removeItem: (key) => kept.delete(key),
  };
  globalThis.fetch = async (url) => {
    const file = String(url).startsWith(FROM) ? String(url).slice(FROM.length) : null;
    const body = { 'package.json': deployed.manifest, 'pnpm-lock.yaml': deployed.lock }[file];
    return body === undefined ? new Response('', { status: 404 }) : new Response(body);
  };
  t.after(() => {
    globalThis.fetch = FETCH;
  });
  const shown = new Map();
  const handlers = new Map();
  const notices = {
    show: (notice, handler) => {
      shown.set(notice.id, notice);
      handlers.set(notice.id, handler);
    },
    remove: (id) => {
      shown.delete(id);
      handlers.delete(id);
    },
  };
  const updates = createUpdates({ developer: true });
  const restarts = [];
  updates.handle('restart-agent', async () => restarts.push(updates.get('agent').state));
  const installs = [];
  const world = {
    deployed,
    kept,
    files,
    storage,
    updates,
    restarts,
    installs,
    pinned: null,
    saved: null,
    fails: null,
    during: null,
    betaFails: null,
    duringBeta: null,
    running: true,
    notices: () => [...shown.values()],
    press: async (id) => handlers.get(id)(),
    drops: () => [...shown.values()].filter((notice) => DROPS.test(notice.id)),
    deploy(version) {
      deployed.manifest = manifestOf(version);
      deployed.lock = lockOf(version);
    },
    put(manifest) {
      const base = JSON.parse(manifest);
      const version =
        world.pinned ?? merge(base, settle(readLayer(world.saved), base).layer).dependencies[NAME];
      if (version === 'none') delete files[INSTALLED];
      else files[INSTALLED] = JSON.stringify({ version });
    },
    async install(source) {
      installs.push({
        beta: Boolean(source.read),
        record: storage.getItem(BETAS) !== null,
        drops: world.drops().map((notice) => notice.id),
      });
      if (source.read) {
        world.duringBeta?.();
        if (world.betaFails) throw world.betaFails;
        files[APPLIED] = await source.read('package.json');
        files[RECEIPT] = await source.read('pnpm-lock.yaml');
        world.put(files[APPLIED]);
        return true;
      }
      world.during?.();
      if (world.fails) throw world.fails;
      files[APPLIED] = deployed.manifest;
      files[RECEIPT] = deployed.lock;
      world.put(deployed.manifest);
      return true;
    },
    async check() {
      await world.betas.apply((source) => world.install(source));
      if (world.running)
        updates.checked('agent', { state: 'ready', progress: null, actions: ['restart-agent'] });
    },
    async offer() {
      try {
        await world.check();
      } catch (error) {
        updates.fail('agent', error);
      }
    },
  };
  updates.handle('retry', () => world.offer());
  world.betas = createBetas({
    storage,
    root: directory(files),
    kernel: async () => null,
    updates,
    notices,
    ask: async () => true,
    reinstall: () => world.check(),
    installed: async () => JSON.parse(files[INSTALLED] ?? '{}').version ?? null,
    from: new URL(FROM),
  });
  world.betas.show();
  return world;
}

const marked = (world) => ({
  beta: world.updates.get('agent').beta,
  warning: world.notices().find((notice) => notice.id.startsWith('beta:agent:'))?.title ?? null,
});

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
            body: `Seven updated its certified agent to 8.8.4, so it removed the beta ${BETA}. Install the beta again from Install / Update. ${UNSWITCHED}`,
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
            body: `Seven now ships certified slicc-agent ${BETA}, so the beta ${BETA} is no longer needed. ${UNSWITCHED}`,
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
      const refused = `Seven already dropped the beta ${BETA} and installs its certified lock instead. ${failure}`;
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
        `Seven already dropped the beta ${BETA} and installs its certified lock instead.`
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
              title: `Seven removed the beta ${BETA}`,
              body: `Seven installed its certified lock, but /opt/agent has ${has} instead of 8.8.4. ${UNSWITCHED}`,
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
      back: `Seven went back to certified ${CERTIFIED}.`,
    },
    {
      name: 'a user’s saved pin (kernel users report or off, where /opt/agent’s layer applies): the beta’s validation finds 8.8.2, the certified install keeps that pin, so the message names 8.8.2, not certified 8.8.3',
      set: (world) => {
        world.saved = SAVED;
      },
      problem: '/opt/agent has 8.8.2 instead',
      has: '8.8.2',
      back: `Seven installed its certified lock, but /opt/agent has 8.8.2 instead of ${CERTIFIED}.`,
    },
    {
      name: 'no agent: the certified install leaves /opt/agent without an agent, so the message says so',
      set: (world) => {
        world.betaFails = BETA_FAILS;
        world.pinned = 'none';
      },
      problem: NOT_FOUND,
      has: null,
      back: `Seven installed its certified lock, but /opt/agent has no agent instead of ${CERTIFIED}.`,
    },
    {
      name: 'a changed certified pin: seven deploys 8.8.4 while the beta installs, the certified install applies 8.8.4, so the message names 8.8.4, not the record’s 8.8.3',
      set: (world) => {
        world.betaFails = BETA_FAILS;
        world.duringBeta = () => world.deploy('8.8.4');
      },
      problem: NOT_FOUND,
      has: '8.8.4',
      back: 'Seven went back to certified 8.8.4.',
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
