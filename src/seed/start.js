export const RETRIED = 'slicc-os.uncontrolled';
export const RESTORE = 'restore';

export function biosOf(
  controller = globalThis.navigator?.serviceWorker?.controller,
  here = import.meta.url
) {
  return new URL(controller?.scriptURL ? './' : '../', controller?.scriptURL ?? here).href;
}

export async function tripTarget(container = globalThis.navigator?.serviceWorker) {
  const registration = await Promise.resolve(container?.getRegistration?.()).catch(() => null);
  return biosOf(registration?.active ?? registration?.waiting ?? registration?.installing);
}

export const REFUSED =
  'SLICC didn’t load its own code: one of its files changed after SLICC installed it, or is missing. Reloading goes through the BIOS, which puts SLICC’s files back.';

export const STATUS = new URL('../__slicc/integrity', import.meta.url);

export function stoppedText(path) {
  return `One of SLICC’s files, ${path}, keeps changing, so SLICC stopped putting it back and won’t run it. SLICC tries again in about 10 minutes. Reload after that.`;
}

export const UNCONTROLLED =
  'SLICC’s service worker isn’t running in this page, so SLICC couldn’t load its code. Reloading goes through the BIOS, which starts it again.';

const LONGEST = 400;

export function filesState(fetcher = fetch) {
  return Promise.resolve()
    .then(() => fetcher(STATUS))
    .then((response) => (response.ok ? response.json() : null))
    .catch(() => null);
}

export function whatFailed(error) {
  const named = error?.name && error?.message ? `${error.name}: ${error.message}` : String(error);
  return `SLICC stopped while starting: ${named}`.slice(0, LONGEST);
}

export function explain(error, files, worker = true) {
  if (files?.stopped?.[0]) return stoppedText(files.stopped[0]);
  if (files?.changed?.length) return REFUSED;
  if (!worker) return UNCONTROLLED;
  return whatFailed(error);
}

export function refused(doc = document, go = (url) => location.replace(url), why = REFUSED) {
  const box = doc.createElement('main');
  box.dataset.refused = '';
  const title = doc.createElement('h1');
  title.textContent = 'SLICC couldn’t start';
  const text = doc.createElement('p');
  text.textContent = why;
  const button = doc.createElement('button');
  button.type = 'button';
  button.textContent = 'Reload';
  button.addEventListener('click', async () =>
    go(`${await tripTarget()}${doc.location?.hash ?? ''}`)
  );
  box.append(title, text, button);
  doc.body.replaceChildren(box);
  return box;
}

export function droppedPage(doc, names, droppedLine) {
  const box = doc.createElement('main');
  box.dataset.dropped = '';
  const text = doc.createElement('p');
  text.textContent = droppedLine(names);
  box.append(text);
  doc.body.replaceChildren(box);
  return box;
}

export function seatPage(at = location) {
  if (!new URLSearchParams(at.hash.slice(1)).has('seat')) return null;
  return new URL(`join.html${at.hash}`, import.meta.url).href;
}

export function controlled(container = globalThis.navigator?.serviceWorker) {
  return !container || Boolean(container.controller);
}

function servedHost() {
  try {
    const url = new URL('./seven-host.js', import.meta.url).href;
    const entry = performance
      .getEntriesByName(url, 'resource')
      .findLast((item) => item.initiatorType === 'script');
    const digest = entry?.serverTiming?.find(({ name }) => name === 'host')?.description;
    if (typeof digest === 'string' && /^[a-f0-9]{64}$/.test(digest)) return digest;
  } catch {}
  return 'unknown';
}

function clearTrip(store) {
  const previous = /^host:([a-f0-9]{64}|unknown)$/.exec(store.getItem(RETRIED));
  store.removeItem(RETRIED);
  if (previous)
    console.warn(`seed repair: ./seven-host.js served=${previous[1]} expected=${servedHost()}`);
}

const OS_TRIP = /^os:(?:follow|follower|os)\.js$/;

export function tripped(worker, storage, cause) {
  try {
    const store = storage();
    const previous = store.getItem(RETRIED);
    if (!cause && worker()) {
      if (OS_TRIP.test(previous)) return 'os';
      clearTrip(store);
      return previous ? 'restored' : 'fresh';
    }
    if (previous) return 'restored';
    if (cause) {
      const digest = servedHost();
      store.setItem(RETRIED, `host:${digest}`);
      console.warn(`seed repair: ./seven-host.js served=${digest} expected=unknown cause=${cause}`);
    } else store.setItem(RETRIED, String(Date.now()));
    return 'restore';
  } catch {
    return 'restored';
  }
}

function osTripped(storage, entry, error) {
  try {
    storage().setItem(RETRIED, `os:${entry}`);
    const name =
      typeof error?.name === 'string' && /^[A-Za-z]{1,40}$/.test(error.name)
        ? error.name
        : 'unknown';
    const message = (typeof error?.message === 'string' ? error.message : '')
      .replace(/(['"`]).*?\1|\b[a-z][\w+.-]*:\/\/\S*/gi, '…')
      .replace(/[^\w ,.:;()…-]/g, '')
      .slice(0, 120);
    console.warn(
      `seed repair: ./${entry} cause=os-import-rejected error=${name} message=${message}`
    );
    return true;
  } catch {
    return false;
  }
}

function forgetTrip(storage) {
  try {
    clearTrip(storage());
  } catch {}
}

export async function start({
  seat = seatPage,
  go = (url) => location.replace(url),
  worker = () => controlled(),
  storage = () => sessionStorage,
  at = location,
  target = () => tripTarget(),
  handoff = () => import('./handoff.js'),
  host = () => import('./seven-host.js'),
  follow = () => import('./follow.js'),
  follower = () => import('./follower.js'),
  os = () => import('./os.js'),
  full = () => import('./full.js'),
  fail = refused,
  check = filesState,
  doc = globalThis.document,
} = {}) {
  const guard = await Promise.resolve()
    .then(host)
    .then((module) =>
      typeof module?.refusesBoot === 'function' && typeof module.notSeven === 'function'
        ? { module }
        : {
            cause: 'missing-exports',
            error: new TypeError('seven-host.js did not provide the host check'),
          }
    )
    .catch((error) => ({
      cause: 'import-rejected',
      error: error ?? new Error('seven-host.js import was rejected without a reason'),
    }));
  if (guard.module?.refusesBoot(at)) {
    forgetTrip(storage);
    return guard.module.notSeven(doc, at.origin);
  }
  const trip = tripped(worker, storage, guard.cause);
  if (trip === 'restore') return go(`${await target()}?${RESTORE}${at.hash}`);
  if (!guard.module) {
    await Promise.resolve()
      .then(handoff)
      .then((hand) => hand.forgetHandOffs())
      .catch(() => {});
    console.error(guard.error);
    return fail(undefined, undefined, explain(guard.error, await check(), worker()));
  }
  let hand;
  try {
    hand = await handoff();
  } catch (error) {
    console.error(error);
    return fail(undefined, undefined, explain(error, await check(), worker()));
  }
  const clear = () => hand.clearHandOff();
  const names = hand.dropped();
  if (names) {
    hand.forgetHandOffs();
    return droppedPage(doc, names, hand.droppedLine);
  }
  const guest = seat();
  if (guest) {
    clear();
    return go(guest);
  }
  const asked = at.hash;
  let entry = 'follow.js';
  try {
    const { takeFollow } = await follow();
    if (takeFollow()) {
      clear();
      entry = 'follower.js';
      await follower();
    } else {
      entry = 'os.js';
      await os();
    }
    if (trip === 'os') forgetTrip(storage);
  } catch (error) {
    const noRoom = await full().then(
      ({ fullStorage }) => fullStorage(error),
      () => null
    );
    if (!noRoom && trip === 'fresh' && osTripped(storage, entry, error))
      return go(`${await target()}?${RESTORE}${asked}`);
    hand.forgetHandOffs();
    console.error(error);
    fail(undefined, undefined, noRoom ?? explain(error, await check(), worker()));
  }
}

export function uncached(target = globalThis) {
  target.addEventListener('unload', () => {});
  target.addEventListener('pageshow', (event) => {
    if (event.persisted) target.location.reload();
  });
}

uncached();
await start();
