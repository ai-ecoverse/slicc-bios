import { createKernelModel } from '@ai-ecoverse/slicc-spectrum/kernel';
import * as spectrumUi from '@ai-ecoverse/slicc-spectrum/ui';
import { consoleHub, prompted, shell, terminalKernel } from './kido-host.js';

const { surfaces } = spectrumUi;
const status = document.getElementById('kido-status');
const params = new URLSearchParams(location.search);
for (const [name, value] of new URLSearchParams(location.hash.slice(1))) params.set(name, value);

export const FETCH_HOSTS = [
  'registry.npmjs.org',
  'cdn.jsdelivr.net',
  'raw.githubusercontent.com',
  'api.github.com',
];

function say(text, state = 'booting') {
  status.textContent = text;
  status.dataset.state = state;
}

function network() {
  const mode = params.get('net') ?? 'fetch';
  if (mode === 'off') return { net: null, said: 'no network' };
  const hosts = params.get('hosts')?.split(',').filter(Boolean) ?? FETCH_HOSTS;
  return { net: { hosts }, said: `fetch() for http://{${hosts.join(',')}}` };
}

function boot(worker) {
  const mode = params.get('boot') === 'cold' ? 'cold' : 'instant';
  const assets = params.get('assets') ?? new URL('../opt/kido/r4/', import.meta.url).href;
  const wasmUrl =
    params.get('wasm') ?? new URL('../opt/kido/kido_wasm_entry.wasm', import.meta.url).href;
  const { net, said } = network();
  const connects = [];
  let last = null;
  const ready = new Promise((resolve, reject) => {
    worker.addEventListener('message', ({ data }) => {
      if (data?.type === 'ready') resolve({ ...data, said });
      if (data?.type === 'error') reject(new Error(data.message));
      if (data?.type === 'connect') connects.push(`${data.host}:${data.port}`);
      if (data?.type === 'stats') last = data;
      if (data?.type === 'halted') say(`kido halted: ${JSON.stringify(data)}`, 'failed');
    });
    worker.addEventListener('error', (event) => reject(new Error(event.message ?? 'worker error')));
  });
  say(`kido: ${mode === 'cold' ? 'cold booting XNU' : 'restoring the warm Darwin snapshot'}`);
  worker.postMessage({ type: 'boot', mode, assets, wasmUrl, net });
  return { ready, connects, stats: () => last };
}

const app = document.querySelector('slicc-app');
app.layoutKey = 'slicc-os.kido-layout';
const layouts = { terminal: { side: 'center', open: ['phone', 'tablet', 'desktop'] } };
app.surfaces = surfaces
  .filter((surface) => surface.id in layouts)
  .map((surface) => ({ ...surface, ...layouts[surface.id] }));

try {
  const worker = new Worker(new URL('kido-worker.js', import.meta.url), { type: 'module' });
  const hub = consoleHub(worker);
  const { ready, connects, stats } = boot(worker);
  const cold = params.get('boot') === 'cold';
  const shown = cold ? prompted(hub, '# ', 1800000) : null;
  const info = await ready;
  if (cold) {
    say('kido: cold booting XNU, waiting for the shell');
    info.promptMs = (await shown).ms;
  }
  const exec = shell(hub);
  const probe = await exec('uname -srm');
  const up = Math.round(info.totalMs + (info.promptMs ?? 0));
  say(`kido: ${probe.stdout.trim()} up in ${up} ms (${info.mode}) · ${info.said}`, 'ready');
  const root = await navigator.storage.getDirectory();
  const kernel = terminalKernel(hub);
  const model = createKernelModel({
    kernel,
    root,
    storage: localStorage,
    files: { skip: ['/node_modules', '/opt'], hide: ['/.slicc'] },
    terminals: { argv: ['sh'], cwd: undefined, env: {} },
  });
  app.model = model;
  globalThis.sliccKido = { worker, hub, exec, kernel, model, info, connects, stats };
} catch (error) {
  console.error(error);
  say(`kido failed: ${error?.message ?? error}`, 'failed');
  globalThis.sliccKido = { error: String(error?.stack ?? error) };
}
