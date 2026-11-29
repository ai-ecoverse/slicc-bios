import { createKernel as createSliccKernel } from '@ai-ecoverse/slicc-kernel';
import { createKernelModel } from '@ai-ecoverse/slicc-spectrum/kernel';
import * as spectrumUi from '@ai-ecoverse/slicc-spectrum/ui';
import * as unkernel from 'unkernel';
import { APPROVALS_LAYOUT, createApprovals } from './approvals.js';
import { pickTransport } from './transport.js';
import { hostCommands, opfsFs, terminalKernel } from './unkernel-host.js';
import {
  guestScript,
  guestTransport,
  readCa,
  SEVEN_PROXY_PORT,
  serveProxy,
  sevenBackend,
} from './unkernel-net.js';
import { sudoApprovals } from './unkernel-pam.js';

const { surfaces } = spectrumUi;
const status = document.getElementById('unkernel-status');
const params = new URLSearchParams(location.search);
for (const [name, value] of new URLSearchParams(location.hash.slice(1))) params.set(name, value);
const flag = (name, fallback) => (params.has(name) ? params.get(name) !== '0' : fallback);

const MIRROR = 'https://mirror.unkernel.dev/github/pithings/unkernel/releases/download/';
export const FETCH_HOSTS = [
  'registry.npmjs.org',
  'cdn.jsdelivr.net',
  'raw.githubusercontent.com',
  'api.github.com',
  'mirror.unkernel.dev',
];

function say(text, state = 'booting') {
  status.textContent = text;
  status.dataset.state = state;
}

async function version() {
  const response = await fetch(new URL('../node_modules/unkernel/package.json', import.meta.url));
  return (await response.json()).version;
}

async function distroUrl(name) {
  if (!name || name === 'none') return undefined;
  if (/^https?:|^\//.test(name)) return name;
  return `${MIRROR}v${await version()}/${name}.erofs`;
}

function dataDisk() {
  if (!flag('data', true)) return Promise.resolve([]);
  return new Promise((resolve) => {
    navigator.locks
      .request('slicc-unkernel-data', { ifAvailable: true }, (lock) => {
        resolve([{ kind: 'data', template: 'bundled', mode: lock ? 'persistent' : 'snapshot' }]);
        return lock ? new Promise(() => {}) : undefined;
      })
      .catch(() => resolve([{ kind: 'data', template: 'bundled', mode: 'snapshot' }]));
  });
}

const sevenNet = { kind: null, backend: null, proxy: false };

function network(worker) {
  const mode = params.get('net') ?? 'seven';
  const wisp = params.get('wisp');
  if (mode === 'off') return { net: undefined, said: 'no network' };
  if (mode === 'seven') {
    sevenNet.proxy = worker || flag('proxy', false);
    if (worker) return { net: undefined, said: 'seven proxy over vsock' };
    sevenNet.backend = sevenBackend({ dial });
    return {
      net: sevenNet.backend,
      said: sevenNet.proxy ? 'seven transparent + proxy over vsock' : 'seven transparent',
    };
  }
  if (mode === 'wisp') {
    if (!wisp) throw new Error('net=wisp needs wisp=wss://…');
    const routes = Object.fromEntries(FETCH_HOSTS.map((host) => [host, `https://${host}`]));
    if (worker)
      return {
        net: { kind: 'net', backend: { kind: 'wisp', servers: wisp, routes } },
        said: `Wisp ${wisp}`,
      };
    return {
      net: unkernel.fetchRoutes(unkernel.wispBackend(wisp), routes),
      said: `Wisp ${wisp}`,
    };
  }
  if (worker) return { net: undefined, said: 'no network (net=fetch needs worker=0)' };
  const routes = Object.fromEntries(
    FETCH_HOSTS.map((host) => [host, (request) => fetch(request.url.replace(/^http:/, 'https:'))])
  );
  return {
    net: unkernel.fetchRoutes(undefined, routes),
    said: `fetch() for http://{${FETCH_HOSTS.join(',')}}`,
  };
}

const notes = [];
function notify(text) {
  notes.push(text);
  say(`guest: ${text}`, 'ready');
  console.info(`[unkernel guest] ${text}`);
}

let slicc;
function sliccKernel() {
  slicc ??= (async () => {
    const root = await navigator.storage.getDirectory();
    const { kind, transport } = await pickTransport();
    sevenNet.kind = kind;
    const guest = kind === 'page' ? guestTransport(transport) : transport;
    return createSliccKernel({ root, users: 'off', network: { transport: guest } });
  })();
  return slicc;
}

async function dial() {
  return (await sliccKernel()).dial({ port: SEVEN_PROXY_PORT });
}

async function connectGuest(vm, root) {
  if (sevenNet.proxy) serveProxy(vm, { dial });
  await sliccKernel();
  const pem = await readCa(root);
  const started = performance.now();
  const setup = await vm.exec('sh', ['-c', guestScript({ pem, proxy: sevenNet.proxy })], {
    user: 'root',
  });
  if (setup.exitCode !== 0) throw new Error(`guest network setup: ${setup.stderr.trim()}`);
  return Math.round(performance.now() - started);
}

const approvals = createApprovals({ channel: new BroadcastChannel('slicc-approvals-unkernel') });
approvals.own();

async function boot() {
  const support = await unkernel.checkSupport();
  if (!support.ok) throw new Error(support.problems.join('; '));
  const root = await navigator.storage.getDirectory();
  const worker = flag('worker', globalThis.crossOriginIsolated === true);
  const cpus = Number(params.get('cpus') ?? 1);
  const memoryMiB = params.has('mem') ? Number(params.get('mem')) : undefined;
  const distroName = params.get('distro') ?? 'alpine';
  const distro = await distroUrl(distroName);
  const { net, said } = network(worker);
  const mounts = flag('mount', true)
    ? { '/mnt/slicc': opfsFs(root, { hide: ['/os', '/.slicc', '/.slicc-unlinked'] }) }
    : undefined;
  const started = performance.now();
  say(`unkernel: booting ${distroName}${worker ? ` in a worker, ${cpus} CPU` : ' inline'}`);
  const vm = await unkernel.createKernel({
    distro,
    worker,
    ...(worker && cpus > 1 ? { cpus } : {}),
    ...(memoryMiB ? { memoryMiB } : {}),
    disks: await dataDisk(),
    net,
    mounts,
    commands: hostCommands({ notify, sliccKernel }),
    onProgress: (progress) => say(`unkernel: ${progress.stage}`),
    log: (line) => console.debug(`[unkernel] ${line}`),
  });
  void vm.exited.then((end) => say(`unkernel exited: ${JSON.stringify(end)}`, 'failed'));
  const probe = await vm.exec('uname', ['-srm']);
  const booted = Math.round(performance.now() - started);
  const seven = sevenNet.proxy || sevenNet.backend ? await connectGuest(vm, root) : null;
  const via = seven === null ? said : `${said} (${sevenNet.kind}, setup ${seven} ms)`;
  const pam = await sudoApprovals(vm, {
    root,
    distro: distroName,
    params,
    approve: approvals.approve,
    base: import.meta.url,
    log: (line) => console.info(`[unkernel pam] ${line}`),
  });
  const sudo = pam.state === 'on' ? ' · sudo asks the browser' : '';
  say(`unkernel: ${probe.stdout.trim()} up in ${booted} ms · ${via}${sudo}`, 'ready');
  return { vm, root, booted, distroName, worker, said: via, seven: sevenNet.kind, pam };
}

const app = document.querySelector('slicc-app');
app.layoutKey = 'slicc-os.unkernel-layout';
const layouts = {
  terminal: { side: 'center', open: ['phone', 'tablet', 'desktop'] },
  files: { side: 'left', open: ['tablet', 'desktop'] },
  approvals: APPROVALS_LAYOUT,
};
app.surfaces = surfaces
  .filter((surface) => surface.id in layouts)
  .map((surface) => ({ ...surface, ...layouts[surface.id] }));

try {
  const { vm, root, pam, ...info } = await boot();
  const kernel = terminalKernel(vm);
  const model = createKernelModel({
    kernel,
    root,
    storage: localStorage,
    files: { skip: ['/node_modules', '/opt/agent/node_modules', '/opt/slicc'], hide: ['/.slicc'] },
    terminals: {
      argv: params.get('distro') === 'debian' ? ['bash', '-l'] : ['sh', '-l'],
      cwd: undefined,
      env: { SLICC_HOST: 'unkernel' },
    },
  });
  app.model = { ...model, approvals: approvals.port };
  globalThis.sliccUnkernel = { vm, kernel, model, notes, info, net: sevenNet, pam, approvals };
} catch (error) {
  console.error(error);
  say(`unkernel failed: ${error?.message ?? error}`, 'failed');
  globalThis.sliccUnkernel = { error: String(error?.stack ?? error) };
}
