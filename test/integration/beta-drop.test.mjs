import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BETAS, createBetas, digest } from '../../src/seed/beta.js';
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

async function seven(t) {
  const deployed = { manifest: manifestOf(CERTIFIED), lock: lockOf(CERTIFIED) };
  const files = {
    [APPLIED]: manifestOf(BETA),
    [RECEIPT]: lockOf(BETA),
    [INSTALLED]: JSON.stringify({ name: NAME, version: BETA }),
  };
  const kept = new Map([[BETAS, JSON.stringify(await recordOf(BETA, deployed.lock))]]);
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
  const notices = {
    show: (notice) => shown.set(notice.id, notice),
    remove: (id) => shown.delete(id),
  };
  const updates = createUpdates({ developer: true });
  const restarts = [];
  updates.handle('restart-agent', async () => restarts.push(updates.get('agent').state));
  const installs = [];
  const world = {
    files,
    storage,
    updates,
    restarts,
    installs,
    pinned: null,
    fails: null,
    running: true,
    notices: () => [...shown.values()],
    drops: () => [...shown.values()].filter((notice) => DROPS.test(notice.id)),
    deploy(version) {
      deployed.manifest = manifestOf(version);
      deployed.lock = lockOf(version);
    },
    async install(source) {
      installs.push({
        beta: Boolean(source.read),
        record: storage.getItem(BETAS) !== null,
        drops: world.drops().map((notice) => notice.id),
      });
      if (source.read) {
        files[APPLIED] = await source.read('package.json');
        files[RECEIPT] = await source.read('pnpm-lock.yaml');
        files[INSTALLED] = JSON.stringify({
          version: JSON.parse(files[APPLIED]).dependencies[NAME],
        });
        return true;
      }
      if (world.fails) throw world.fails;
      files[APPLIED] = deployed.manifest;
      files[RECEIPT] = deployed.lock;
      const version = world.pinned ?? JSON.parse(deployed.manifest).dependencies[NAME];
      if (version === 'none') delete files[INSTALLED];
      else files[INSTALLED] = JSON.stringify({ version });
      return true;
    },
    async check() {
      await world.betas.apply((source) => world.install(source));
      if (world.running)
        updates.checked('agent', { state: 'ready', progress: null, actions: ['restart-agent'] });
    },
  };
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
