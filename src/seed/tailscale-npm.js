import { developerOn, REGISTRY } from './beta.js';
import { compare, locked, TIMEOUT } from './packages.js';
import { deployed, PACKAGE, RECEIPT, tailscaleVersion } from './tailscale.js';
import { AGAIN, fetchText, text } from './update.js';

export const ID = 'tailscale';
export const NO_BETAS = 'Tailscale betas aren’t available';
const EXACT = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const SETTLED = new Set(['current', 'installed', 'ready']);

const shape = (row) => (row ? [row.state, row.from, row.to].join('\n') : '');

export function fits(row, pin) {
  return Boolean(row) && SETTLED.has(row.state) && row.from === pin && row.to === pin;
}

export async function shippedPin({ root, read }) {
  try {
    const [manifest, lock] = await Promise.all([read('package.json'), read('pnpm-lock.yaml')]);
    const pin = JSON.parse(manifest)?.dependencies?.[PACKAGE];
    if (typeof pin !== 'string' || !EXACT.test(pin)) return null;
    if (!locked(lock).has(`${PACKAGE}@${pin}`)) return null;
    if ((await text(root, RECEIPT)) !== lock) return null;
    return (await tailscaleVersion(root)) === pin ? pin : null;
  } catch {
    return null;
  }
}

async function latest(fetcher, signal) {
  const response = await fetcher(`${REGISTRY}${PACKAGE}/latest`, { cache: 'no-cache', signal });
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    throw new Error(`npm answered ${response.status}`);
  }
  const doc = await response.json();
  if (doc?.name !== PACKAGE) throw new Error(`npm didn’t answer for ${PACKAGE}`);
  if (typeof doc.version !== 'string' || !EXACT.test(doc.version))
    throw new Error('npm gave no version');
  return doc.version;
}

export function npmStatus(version, pin) {
  if (compare(version, pin) > 0) return { state: 'not-offered', latest: version, reason: NO_BETAS };
  return { state: 'current', latest: version };
}

function failure(error, timeout) {
  const why =
    error?.name === 'TimeoutError'
      ? `no answer in ${timeout / 1000} s`
      : String(error?.message ?? error).split('\n')[0];
  return { state: 'failed', latest: null, reason: `Couldn’t check npm (${why})` };
}

export function createTailscaleNpm({
  updates,
  root,
  developer = null,
  storage = localStorage,
  read = (name) => fetchText(name, deployed, AGAIN),
  fetcher = (url, init) => fetch(url, init),
  timeout = TIMEOUT,
}) {
  let turn = 0;
  let asking = null;
  let shown = false;
  let seen = shape(updates.get(ID));
  const show = (npm) => {
    shown = npm !== null;
    updates.setBeta(ID, { npm });
  };
  const drop = () => {
    turn += 1;
    asking?.abort();
    asking = null;
    if (shown) show(null);
  };
  updates.on('items', (items) => {
    const now = shape(items.find((item) => item.id === ID));
    const moved = now !== seen;
    seen = now;
    if (!(asking || shown) || (!moved && developerOn(storage))) return;
    const at = turn;
    queueMicrotask(() => {
      if (at === turn) drop();
    });
  });

  async function check() {
    asking?.abort();
    const controller = new AbortController();
    asking = controller;
    const at = ++turn;
    const current = () => at === turn;
    const fresh = (pin) => developerOn(storage) && fits(updates.get(ID), pin);
    try {
      if (!developerOn(storage)) return drop();
      const pin = await shippedPin({ root, read });
      if (!current()) return;
      if (!pin || !fresh(pin)) return drop();
      show({ state: 'checking' });
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(timeout)]);
      const npm = await latest(fetcher, signal).then(
        (version) => npmStatus(version, pin),
        (error) => failure(error, timeout)
      );
      if (!current()) return;
      if (!fresh(pin)) return drop();
      show(npm);
    } finally {
      if (asking === controller) asking = null;
    }
  }

  if (developer)
    updates.handleDeveloper({
      on: () => developerOn(storage),
      async set(on) {
        const turning = developer.set(on);
        if (on) void check();
        else drop();
        try {
          await turning;
        } finally {
          if (!developerOn(storage)) drop();
        }
      },
    });

  return { check };
}
