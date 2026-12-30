import { activated } from './seed/activate.js';
import { askInstaller, Gone, startedAgain } from './seed/ask-installer.js';
import { fullStorage } from './seed/full.js';
import { clearHandOff, dropped, droppedLine } from './seed/handoff.js';
import { lend } from './seed/lend.js';
import { STUCK_MS as STUCK } from './seed/limits.js';
import { neverCached } from './seed/site.js';
import { installedOf, outgrown, spares } from './seed/update.js';
import { usersMode } from './seed/users.js';
import { INSTALLER_NAME, resetInstaller, writers } from './seed/writers.js';
import { disarmLine, disarmSix } from './sw/disarm.js';
import { untilOpen } from './sw/open.js';
import { intercept } from './sw/register.js';
import { sixStep } from './sw/six.js';
import { showWorkerless, workerless } from './sw/workerless.js';

neverCached();

const quiet = {
  begin() {},
  report() {},
  done() {},
  stop: showWorkerless,
  fail(name, message) {
    const drawer = document.querySelector('.diagnostics');
    document.querySelector('.splash').dataset.state = 'failed';
    document.querySelector('.verb').textContent = `${name}: ${message}`;
    drawer.classList.add('open');
    drawer.inert = false;
    for (const button of document.querySelectorAll('.retry')) {
      button.hidden = false;
      button.onclick = () => location.reload();
    }
  },
};
const { splash } = await import('./sw/splash.js').catch((error) => {
  console.warn(`bios: booting without the splash, ${error.message}`);
  return { splash: quiet };
});

const missing = workerless();
if (missing) {
  splash.stop(missing);
  throw new Error(`bios: stopped before the first step, ${missing.cause}`);
}

export function uiPage(hash) {
  return new URLSearchParams(hash.slice(1)).has('seat') ? 'os/join.html' : 'os/';
}

const units = ['B', 'kB', 'MB', 'GB'];

function size(bytes) {
  const exponent = Math.min(3, Math.floor(Math.log10(Math.max(bytes, 1)) / 3));
  return `${Number((bytes / 1000 ** exponent).toFixed(1))}${units[exponent]}`;
}

const WRITES = new Set(['install', 'packages']);
const lending = lend();

function connect() {
  const ask = askInstaller(
    () => new SharedWorker(new URL('installer.js', import.meta.url), INSTALLER_NAME)
  );
  const call = (op, args, progress) =>
    ask(op, args, progress, WRITES.has(op) ? [lending.port()] : []);
  call.close = ask.close;
  call.leave = ask.leave;
  return call;
}

const HELLO = 30000;
const QUIET = 15000;

function within(promise, ms, what) {
  let timer;
  const late = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${what} didn't answer within ${ms / 1000} s`)), ms);
  });
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
}

const FLOWING = 30000;

function flowing({ reach, received, busy = [] }) {
  return (
    reach === 'silent' &&
    received !== null &&
    received < FLOWING &&
    busy.some((work) => work.op === 'packages' && work.phase === 'running')
  );
}

function wedged(hello) {
  const { reach, busy = [] } = hello;
  if (reach === 'worker') return 'a service worker answered its downloads';
  if (reach === 'silent' && !flowing(hello)) return 'its downloads got no answer in 10 s';
  const stuck = busy.find((work) => work.phase === 'running' && work.quiet >= STUCK);
  if (!stuck) return null;
  const where = stuck.inflight?.length ? stuck.inflight.join(', ') : stuck.note;
  const at = where ? ` at ${where}` : '';
  return `its ${stuck.op} run made no progress for ${Math.round(stuck.quiet / 1000)} s${at}`;
}

function remember(key, list) {
  if (list.length) return localStorage.setItem(key, JSON.stringify(list));
  return localStorage.removeItem(key);
}

function fixed(changed) {
  return changed.length
    ? `, ${changed.length} changed ${changed.length === 1 ? 'file' : 'files'} put back`
    : '';
}

const KEEPS = ['packages', 'seed'];

async function whole() {
  const [{ RESTORE, usable }, { openIntegrity }, { opfsReader }] = await Promise.all([
    import('./sw/offline.js'),
    import('./sw/integrity.js'),
    import('./sw/opfs.js'),
  ]);
  if (new URLSearchParams(location.search).has(RESTORE)) return false;
  return usable({ ledger: await openIntegrity(), read: opfsReader(), exact: true });
}

async function orInstalled(name, error) {
  if (!KEEPS.includes(name) || !fullStorage(error) || !(await whole().catch(() => false)))
    throw error;
  return 'the browser’s storage is full, so SLICC keeps the installed version';
}

async function step(name, task) {
  const item = document.querySelector(`[data-step="${name}"]`);
  const output = item.querySelector('output');
  item.dataset.state = 'active';
  splash.begin(name);
  let last = '';
  let said = performance.now();
  let beaten = 0;
  const beat = setInterval(() => {
    const now = performance.now();
    const quiet = now - said;
    if (quiet < QUIET || now - beaten < QUIET) return;
    beaten = now;
    output.value = `${last || 'started'}, nothing new for ${Math.round(quiet / 1000)} s`;
    splash.report(name, output.value);
  }, 1000);
  try {
    output.value = await task((text, counted) => {
      last = text;
      said = performance.now();
      output.value = text;
      splash.report(name, text, counted);
    }).catch((error) => orInstalled(name, error));
  } catch (error) {
    item.dataset.state = 'failed';
    output.value = fullStorage(error) ?? error.message;
    splash.fail(name, output.value);
    throw error;
  } finally {
    clearInterval(beat);
    if (item.dataset.state === 'failed') clearHandOff();
  }
  item.dataset.state = 'done';
  document.querySelector('.status progress').value += 1;
  splash.done(name, output.value);
}

let installer;
let born = null;

async function replaced(failed) {
  const { next, hello } = await startedAgain(connect, { failed, born });
  installer = next;
  born = hello.born;
  return hello;
}

async function hello() {
  try {
    return await within(installer('hello'), HELLO, 'the installer');
  } catch (error) {
    if (!(error instanceof Gone)) throw error;
    return replaced(error.message);
  }
}

async function writes(op, args, progress) {
  try {
    return await installer(op, args, progress);
  } catch (error) {
    if (!(error instanceof Gone)) throw error;
    lending.end();
    progress({ note: 'the installer stopped, starting it again' });
    await replaced(error.message);
    return installer(op, args, progress);
  }
}

async function waited(op, args, progress) {
  const { waitedFor: past = null, ...state } = history.state ?? {};
  if (past) history.replaceState(state, '');
  try {
    return await writes(op, { ...args, past }, progress);
  } catch (error) {
    if (error.holder) history.replaceState({ ...state, waitedFor: error.holder }, '');
    throw error;
  }
}

function baseProject() {
  return usersMode() === 'off' ? {} : { base: 'opt/slicc/base' };
}

const repaired = [];
const stopped = [];
const writing = writers();

await step('opfs', async (report) => {
  await writing.take(report);
  await navigator.storage.getDirectory();
  const persisted = await navigator.storage.persist();
  const { quota, usage } = await navigator.storage.estimate();
  return `${persisted ? 'persistent' : 'best effort'}, ${size(quota - usage)} free`;
});

await step('installer', async (report) => {
  const six = await disarmSix();
  installer = connect();
  const first = await hello();
  born = first.born;
  const why = wedged(first);
  if (!why) return `connection #${first.connections}${disarmLine(six)}`;
  report(`connection #${first.connections}: ${why}, starting a new installer`);
  await resetInstaller(localStorage, why, () =>
    within(installer('reset', { reason: `SLICC's BIOS replaced it: ${why}` }), 3000, 'reset').catch(
      () => null
    )
  );
  installer.close();
  const started = await replaced(`the old installer didn't stop (${why})`);
  return `connection #${started.connections}, replaced the installer (${why})${disarmLine(six)}`;
});

await step('packages', async (report) => {
  const from = new URL('packages/package-lock.json', import.meta.url).href;
  const keep = await installedOf([...(await outgrown(from)).keys()]);
  const spare = await spares(from);
  const {
    packages,
    downloaded,
    removed,
    bytes,
    repaired: changed,
    stopped: kept,
    waiting = [],
  } = await waited('packages', { from, ...baseProject(), keep, spare }, (progress) =>
    progress.note
      ? report(progress.note)
      : report(`${progress.done}/${progress.total} ${progress.path}`, progress)
  );
  const pruned = removed ? `, ${removed} removed` : '';
  repaired.push(...changed);
  stopped.push(...kept);
  const later = held(waiting, keep);
  return `${downloaded}/${packages} downloaded from npm, ${size(bytes)}${pruned}${later}${fixed(changed)}`;
});

function held(waiting, keep) {
  const running = waiting.filter((path) => keep.includes(path)).length;
  return [
    [running, 'waiting for the other tab to reload'],
    [waiting.length - running, 'not updated yet because npm didn’t deliver it'],
  ]
    .filter(([count]) => count)
    .map(([count, why]) => `, ${count} ${why}`)
    .join('');
}

function seedInstaller() {
  let hostRepair = false;
  try {
    hostRepair = /^host:(?:[a-f0-9]{64}|unknown)$/.test(
      sessionStorage.getItem('slicc-os.uncontrolled')
    );
  } catch {}
  return (args) =>
    writes('install', { ...args, hostRepair }, ({ repair }) => {
      if (repair) console.warn(repair);
    });
}

const seedRelease = (install, from) =>
  install({ from, to: 'opt/slicc/', files: ['os-release'] }).catch((error) =>
    console.warn(`os-release: ${error.message}`)
  );

async function installSeed({ files, sources }) {
  const from = new URL('seed/', import.meta.url).href;
  const install = seedInstaller();
  const seeded = await install({ from, to: 'os/', files, sources, source: 'os' });
  repaired.push(...seeded.repaired);
  stopped.push(...seeded.stopped);
  await seedRelease(install, from);
  return `os/{${files.join(',')}} ${size(seeded.bytes)}${fixed(seeded.repaired)}`;
}

const SHARED = {
  'kernel-worker-policy.js': '../sw/kernel-worker-policy.js',
  'semver.js': '../sw/semver.js',
  'seven-rule.js': '../sw/seven-rule.js',
  'shown-types.js': '../sw/shown-types.js',
};

const SEED = [
  'activate.js',
  'adobe.js',
  'agent.js',
  'approvals.js',
  'approvals-run.js',
  'ask-installer.js',
  'beta.js',
  'ble.js',
  'bridge.js',
  'bridge-cdp.js',
  'browser.js',
  'callback.html',
  'callback-start.js',
  'callback.js',
  'causes.js',
  'cdp-in.js',
  'cdp.js',
  'clicks.js',
  'clipboard.js',
  'cutover.js',
  'denials.js',
  'dreams.js',
  'durable.js',
  'entry.js',
  'exits.js',
  'extension.js',
  'facade.js',
  'firmware.js',
  'follow.js',
  'follower.js',
  'followers.js',
  'forward.js',
  'frames.js',
  'full.js',
  'guard.js',
  'guard-cookies.js',
  'guard-documents.js',
  'guard-engine.js',
  'guard-focus.js',
  'guard-inside.js',
  'guard-mixed.js',
  'guard-pixels.js',
  'guard-scene.js',
  'guard-sign-in.js',
  'guard-startup.js',
  'guard-worlds.js',
  'guest-folders.js',
  'guest-homes.js',
  'guest-list.js',
  'guest-watch.js',
  'guests.js',
  'handoff.js',
  'held.js',
  'hid.js',
  'index.html',
  'installer-locks.js',
  'inventory.js',
  'jerk.js',
  'join.css',
  'join.html',
  'join-start.js',
  'join.js',
  'layer.js',
  'leaders.js',
  'lease-build.js',
  'lease-facade.js',
  'lease-job.js',
  'lease-peer.js',
  'lease-scope.js',
  'lease-wire.js',
  'lend-worker.js',
  'lend.js',
  'link-placement.js',
  'link-udp.js',
  'link-ws.js',
  'link.js',
  'limits.js',
  'live.js',
  'loopback.js',
  'midi.js',
  'mount-access.js',
  'mounts.js',
  'network.js',
  'notices.js',
  'ntfy.js',
  'open-files.js',
  'os.css',
  'os.js',
  'packages.js',
  'kernel-oauth.js',
  'kernel-worker-policy.js',
  'pair.js',
  'placeholders.js',
  'pnpm-config.js',
  'pnpm-events.js',
  'policy.js',
  'projects.js',
  'present.js',
  'profile.js',
  'recording.js',
  'redirects.js',
  'refused-start.js',
  'releases.js',
  'remote.js',
  'requests.js',
  'rights.js',
  'rule-keeper.js',
  'runtime-net.js',
  'runtime-project.js',
  'runtimes.js',
  'runtimes/slicc-runtime-missing/missing.mjs',
  'runtimes/slicc-runtime-missing/package.json',
  'runtimes/slicc-runtime-net/net.mjs',
  'runtimes/slicc-runtime-net/package.json',
  'scrub-receipts.js',
  'seats.js',
  'second-kernel.js',
  'secrets.js',
  'semver.js',
  'serial.js',
  'serve.js',
  'serve-hub.js',
  'serve-http.js',
  'seven-host.js',
  'seven-rule.js',
  'shown-types.js',
  'site.js',
  'six.js',
  'skills.js',
  'snapshot.js',
  'start.js',
  'storage.js',
  'storage-loss.js',
  'strict-workers.js',
  'sudo-rules.js',
  'support.js',
  'switches.js',
  'switchboard-worker.js',
  'switchboard.js',
  'tabs.js',
  'tags.js',
  'tailscale.js',
  'tailscale-npm.js',
  'tailscale-worker.js',
  'terminal.js',
  'tools.js',
  'transport.js',
  'tray.js',
  'update.js',
  'updates.js',
  'usb.js',
  'user.js',
  'users.js',
  'vault.js',
  'writers.js',
];

await step('seed', () => installSeed({ files: SEED, sources: SHARED }));

const root = new URL('/', import.meta.url);
let scope = root.href;

await step('intercept', async () => {
  const registration = await intercept(
    navigator.serviceWorker,
    new URL('sw.js', import.meta.url),
    root.pathname
  );
  scope = registration.scope;
  const update = registration.installing ?? registration.waiting;
  if (update) await activated(registration, update);
  return registration.scope;
});

if (root.pathname !== new URL('./', import.meta.url).pathname) {
  await sixStep({ root: await navigator.storage.getDirectory() });
}

const ui = new URL(uiPage(location.hash), scope);

await step('navigate', async () => {
  const lost = dropped();
  if (lost) throw new Error(droppedLine(lost));
  remember('slicc-bios.repaired', repaired);
  remember('slicc-bios.stopped', stopped);
  ui.hash = location.hash;
  lending.end();
  await installer.leave();
  await writing.drop();
  return ui.pathname;
});

await untilOpen(() => location.replace(ui), {
  again: () => splash.report('navigate', 'SLICC hasn’t opened yet, asking for it again'),
}).catch((error) => {
  const item = document.querySelector('[data-step="navigate"]');
  item.dataset.state = 'failed';
  item.querySelector('output').value = error.message;
  splash.fail('navigate', error.message);
  clearHandOff();
});
