import { BETAS, createBetas, digest } from '../../src/seed/beta.js';
import { merge, readLayer, settle } from '../../src/seed/layer.js';
import { createUpdates } from '../../src/seed/updates.js';

export const NAME = '@ai-ecoverse/slicc-agent';

const FROM = 'https://seven.invalid/packages/agent/';

export const CERTIFIED = '8.8.3';

export const BETA = '8.99.0';

export const INSTALLED = `opt/agent/node_modules/${NAME}/package.json`;

export const RECEIPT = 'var/lib/slicc/agent/pnpm-lock.yaml';

export const APPLIED = 'var/lib/slicc/agent/package.json';

const DROPS = /^beta:(replaced|caught-up|removed):/;

const FETCH = globalThis.fetch;

export const integrity = (version) =>
  `sha512-${Buffer.from(`slicc-agent ${version}`).toString('base64')}`;

export const lockOf = (version) =>
  `lockfileVersion: '9.0'\n\npackages:\n\n  '${NAME}@${version}':\n    resolution: {integrity: ${integrity(version)}}\n`;

export const manifestOf = (version) =>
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

export async function recordOf(version, deployed) {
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

export async function seven(t, before) {
  const deployed = before?.deployed ?? {
    manifest: manifestOf(CERTIFIED),
    lock: lockOf(CERTIFIED),
  };
  const beta = before?.beta ?? BETA;
  const files = before?.files ?? {
    [APPLIED]: manifestOf(beta),
    [RECEIPT]: lockOf(beta),
    [INSTALLED]: JSON.stringify({ name: NAME, version: beta }),
  };
  const kept =
    before?.kept ?? new Map([[BETAS, JSON.stringify(await recordOf(beta, deployed.lock))]]);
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
    root: before?.root ?? directory(files),
    certs: before?.certs,
    kernel: async () => before?.kernel ?? null,
    fetcher: before?.fetcher,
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

export const marked = (world) => ({
  beta: world.updates.get('agent').beta,
  warning: world.notices().find((notice) => notice.id.startsWith('beta:agent:'))?.title ?? null,
});
