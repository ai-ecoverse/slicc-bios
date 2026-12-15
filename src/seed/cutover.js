import { own, UNSETTLED, untrackedReset, WRITERS } from './writers.js';

export const PROTOCOL = 'slicc7-cutover-v0';
export const MOCK = 'sliccCutoverKernel';
export const CLIENTS = '/__slicc/clients';
export const GRANT = 5000;
export const TAB = 'slicc-tab:';
export const OWNER = 'slicc-agent';

export const CLOSE_OTHERS =
  'Close all other SLICC tabs and workers using this storage, then retry.';

export const FACTS = [
  'Older versions of SLICC can’t open this storage after the update.',
  'Until the update commits, you can cancel the conversion. Once it has committed, it can’t be undone.',
  'Going back to an older version of SLICC later needs a separate backup of this storage, made before the update and verified. Resetting SLICC’s version in place doesn’t bring the old format back. SLICC doesn’t make this backup for you.',
];

export const RUNS = [
  'slicc-packages',
  'slicc-pnpm-store',
  'slicc-agent-install',
  'slicc-optional',
  'slicc-tailscale',
  'slicc-six-upgrade',
  'slicc-os.six-import',
  'slicc-six-kernel',
  'slicc-tray-leader-active',
];

const VIEWS = {
  'cutover-required': {
    tone: 'confirmation',
    title: 'Update SLICC’s storage?',
    lead: 'This version of SLICC keeps its files in a faster format, so it has to update this storage before it can open it. SLICC won’t convert this storage unless you choose Update storage.',
    steps: ['Before you update, close all other SLICC tabs and workers using this storage.'],
    facts: true,
    actions: [
      ['cancel', 'Cancel'],
      ['confirm', 'Update storage'],
    ],
  },
  'close-other-tabs': {
    tone: 'confirmation',
    title: 'Close other SLICC tabs',
    lead: CLOSE_OTHERS,
    steps: ['SLICC checks again only when you choose Retry.'],
    facts: true,
    actions: [
      ['cancel', 'Cancel'],
      ['retry', 'Retry'],
    ],
  },
  'cutover-unavailable': {
    tone: 'warning',
    title: 'SLICC can’t update this storage',
    lead: 'SLICC can’t make sure that nothing else is writing to this storage, so it won’t update it. Retrying won’t change that.',
    steps: [
      'Cancel stops this conversion. SLICC hasn’t verified that an older version of SLICC can open this storage.',
      'If you need this version, keep a separate backup of SLICC’s files first. Then quit the browser completely and open SLICC again in a single tab, with nothing else from SLICC running.',
    ],
    actions: [['cancel', 'Cancel']],
  },
  'ambiguous-legacy-rename': {
    tone: 'warning',
    title: 'This storage needs an export first',
    lead: 'An interrupted rename left a source folder and a destination folder. Each may hold the only copy of some files. SLICC won’t merge, delete, overwrite or hide either folder.',
    steps: [
      'Before SLICC can update this storage, both folders and their metadata need an export to separate storage, each verified on its own.',
      'Cancel leaves both folders as they are.',
    ],
    actions: [['cancel', 'Cancel']],
  },
};

const UNSCOPED = {
  tone: 'warning',
  title: 'SLICC can’t open this storage',
  lead: 'The kernel didn’t say which storage it means, so SLICC won’t open or change any.',
  steps: ['Cancel leaves SLICC’s storage as it is.'],
  actions: [['cancel', 'Cancel']],
};

const BLOCKED = {
  tone: 'warning',
  title: 'SLICC can’t open this storage',
  lead: 'The kernel reported a state SLICC doesn’t know, so SLICC won’t open or change this storage.',
  steps: ['Cancel leaves this storage as it is.'],
  actions: [['cancel', 'Cancel']],
};

const WORKING = {
  reason: 'working',
  tone: 'confirmation',
  title: 'Updating SLICC’s storage',
  lead: 'SLICC checks that nothing else uses this storage, then updates it. Keep this tab open.',
  steps: [],
  facts: [],
  actions: [],
};

export function storageLabel(scope, host = globalThis.location?.host ?? '') {
  const label = typeof scope?.label === 'string' ? scope.label.trim() : '';
  return label || `SLICC’s files in this browser (${host})`;
}

export function scoped(scope) {
  return typeof scope?.key === 'string' && scope.key.length > 0;
}

export function describe(notice, host) {
  const reason = notice?.reason;
  const known = Object.hasOwn(VIEWS, reason) ? VIEWS[reason] : null;
  const view = reason === 'close-other-tabs' && notice.retryable !== true ? null : known;
  const where = scoped(notice?.scope);
  const shown = where ? (view ?? (known ? VIEWS['cutover-unavailable'] : BLOCKED)) : UNSCOPED;
  return {
    reason: !where ? 'unscoped' : view ? reason : known ? 'cutover-unavailable' : 'blocked',
    tone: shown.tone,
    title: shown.title,
    scope: where ? `Storage: ${storageLabel(notice.scope, host)}` : '',
    lead: shown.lead,
    steps: shown.steps,
    facts: shown.facts ? FACTS : [],
    actions: shown.actions.map(([choice, label]) => ({ choice, label })),
  };
}

export function chosen(view, choice) {
  return view.actions.some((action) => action.choice === choice) ? choice : 'cancel';
}

const STYLE = `
dialog {
  box-sizing: border-box;
  max-inline-size: calc(100vw - 2 * var(--swc-spacing-300));
  max-block-size: calc(100dvh - 2 * var(--swc-spacing-300));
  padding: 0;
  border: none;
  border-radius: var(--swc-corner-radius-extra-large-default);
  background: var(--swc-background-layer-2-color);
  color: inherit;
  box-shadow: var(--swc-drop-shadow-elevated);
  overflow: auto;
  overscroll-behavior: contain;
}
dialog::backdrop {
  background: light-dark(
    color-mix(in srgb, var(--swc-overlay-color) calc(var(--swc-overlay-opacity-light) * 100%), transparent),
    color-mix(in srgb, var(--swc-overlay-color) calc(var(--swc-overlay-opacity-dark) * 100%), transparent)
  );
}
sp-alert-dialog {
  --mod-alert-dialog-min-width: min(var(--swc-alert-dialog-minimum-width), calc(100vw - 2 * var(--swc-spacing-300)));
  --mod-alert-dialog-max-width: min(var(--swc-alert-dialog-maximum-width), calc(100vw - 2 * var(--swc-spacing-300)));
  --mod-alert-dialog-padding: clamp(var(--swc-spacing-400), 6vw, var(--swc-spacing-500));
  --mod-alert-dialog-title-font-size: var(--swc-alert-dialog-title-font-size);
  --mod-alert-dialog-body-font-size: var(--swc-alert-dialog-description-font-size);
  --mod-alert-dialog-description-to-buttons: var(--swc-spacing-500);
  --system-alert-dialog-divider-background-color: transparent;
}
@media (max-width: 512px) {
  sp-alert-dialog {
    --mod-alert-dialog-min-width: calc(100vw - 2 * var(--swc-spacing-300));
  }
}
@media (forced-colors: active) {
  dialog {
    outline: solid;
  }
  sp-alert-dialog {
    border: none;
  }
}
.content {
  inline-size: calc(var(--mod-alert-dialog-max-width) - 2 * var(--mod-alert-dialog-padding));
  max-inline-size: 100%;
  box-sizing: border-box;
  display: grid;
  gap: var(--swc-spacing-300);
  padding: var(--swc-spacing-75);
  overflow-wrap: anywhere;
}
p {
  margin: 0;
}
.scope {
  color: var(--swc-neutral-subdued-content-color-default);
  font-size: var(--swc-font-size-75);
}
.lead {
  font-weight: var(--swc-bold-font-weight);
}
ul {
  display: grid;
  gap: var(--swc-spacing-100);
  margin: 0;
  padding: 0;
  list-style: none;
}
li {
  display: flex;
  align-items: flex-start;
  gap: var(--swc-spacing-100);
}
li > .icon {
  flex: none;
  margin-block-start: var(--swc-spacing-50);
  --swc-icon-color: var(--swc-informative-visual-color);
}
.facts li > .icon {
  --swc-icon-color: var(--swc-notice-visual-color);
}
.working {
  display: flex;
  align-items: center;
  gap: var(--swc-spacing-200);
}
`;

function themed(app, doc) {
  return app?.shadowRoot?.querySelector('sp-theme') ?? doc.body;
}

function item(doc, text, icon) {
  const li = doc.createElement('li');
  const mark = doc.createElement(icon);
  mark.className = 'icon';
  mark.setAttribute('size', 's');
  mark.setAttribute('aria-hidden', 'true');
  const span = doc.createElement('span');
  span.textContent = text;
  li.append(mark, span);
  return li;
}

function list(doc, name, texts, icon) {
  const ul = doc.createElement('ul');
  ul.className = name;
  ul.dataset[name] = '';
  for (const text of texts) ul.append(item(doc, text, icon));
  return ul;
}

function paragraph(doc, name, text) {
  const p = doc.createElement('p');
  p.className = name;
  p.dataset[name] = '';
  p.textContent = text;
  return p;
}

export function prompter({ app, doc = app?.ownerDocument ?? globalThis.document } = {}) {
  let host = null;
  let dialog = null;
  let settle = null;

  function mount() {
    if (host?.isConnected) return;
    host = doc.createElement('div');
    host.dataset.cutover = '';
    const shadow = host.attachShadow({ mode: 'open' });
    const style = doc.createElement('style');
    style.textContent = STYLE;
    dialog = doc.createElement('dialog');
    dialog.setAttribute('role', 'alertdialog');
    dialog.setAttribute('aria-labelledby', 'title');
    dialog.setAttribute('aria-describedby', 'body');
    dialog.addEventListener('cancel', (event) => {
      event.preventDefault();
      settle?.('cancel');
    });
    shadow.append(style, dialog);
    themed(app, doc).append(host);
  }

  function show(view) {
    mount();
    host.dataset.cutover = view.reason;
    const alert = doc.createElement('sp-alert-dialog');
    alert.setAttribute('variant', view.tone);
    const title = doc.createElement('h2');
    title.id = 'title';
    title.slot = 'heading';
    title.textContent = view.title;
    const body = doc.createElement('div');
    body.id = 'body';
    body.className = 'content';
    body.append(paragraph(doc, 'scope', view.scope ?? ''), paragraph(doc, 'lead', view.lead));
    if (view.steps.length) body.append(list(doc, 'steps', view.steps, 'swc-icon-info-circle'));
    if (view.facts.length) body.append(list(doc, 'facts', view.facts, 'swc-icon-alert-triangle'));
    if (!view.actions.length) {
      const working = doc.createElement('div');
      working.className = 'working';
      const circle = doc.createElement('swc-progress-circle');
      circle.setAttribute('size', 's');
      circle.setAttribute('indeterminate', '');
      circle.setAttribute('label', view.title);
      working.append(circle, paragraph(doc, 'status', 'Working…'));
      body.append(working);
    }
    alert.append(title, body);
    const answer = settle;
    const buttons = view.actions.map(({ choice, label }) => {
      const button = doc.createElement('swc-button');
      button.slot = 'button';
      button.dataset.choice = choice;
      if (choice === 'cancel') {
        button.setAttribute('variant', 'secondary');
        button.setAttribute('fill-style', 'outline');
      } else button.setAttribute('variant', 'accent');
      button.textContent = label;
      button.addEventListener('click', () => {
        if (settle === answer) answer(choice);
      });
      return button;
    });
    alert.append(...buttons);
    dialog.replaceChildren(alert);
    if (!dialog.open) dialog.showModal();
    buttons[0]?.focus();
  }

  return {
    ask(view, signal) {
      settle?.('cancel');
      return new Promise((resolve) => {
        const done = (choice) => {
          settle = null;
          signal?.removeEventListener('abort', gone);
          const picked = chosen(view, choice);
          if (picked === 'cancel') this.close();
          else show({ ...WORKING, scope: view.scope });
          resolve(picked);
        };
        const gone = () => done('cancel');
        settle = done;
        if (signal?.aborted) return done('cancel');
        signal?.addEventListener('abort', gone);
        show(view);
      });
    },
    close() {
      settle?.('cancel');
      if (dialog?.open) dialog.close();
      host?.remove();
      host = null;
      dialog = null;
    },
  };
}

function once(task) {
  let done = null;
  return () => {
    done ??= Promise.resolve().then(task);
    return done;
  };
}

function exclusiveWriter(locks, signal) {
  const gate = Promise.withResolvers();
  const hold = Promise.withResolvers();
  const released = new Promise((resolve) =>
    resolve(
      locks.request(WRITERS, { mode: 'exclusive', signal }, (lock) => {
        if (signal.aborted || lock?.name !== WRITERS || lock.mode !== 'exclusive')
          return gate.resolve(false);
        gate.resolve(true);
        return hold.promise;
      })
    )
  ).catch(() => gate.resolve(false));
  return { granted: gate.promise, release: hold.resolve, released };
}

export function managedWriters({
  locks = globalThis.navigator?.locks,
  hold,
  census,
  drain = async () => {},
  writes = own,
  wait = GRANT,
  uncertain = () => false,
  history,
} = {}) {
  let draining = null;
  let restoring = null;
  let refused = false;
  function reopen(after) {
    restoring = Promise.resolve(after)
      .then(() => hold.take())
      .then((held) => {
        if (!held) throw new Error('SLICC could not restore its shared storage-writer lock');
        writes.open();
      });
    restoring.then(
      () => {
        restoring = null;
      },
      () => {
        refused = true;
      }
    );
    return restoring;
  }
  function unavailable(scope) {
    if (!scoped(scope) || refused || uncertain()) return 'unknown';
    if (typeof locks?.request !== 'function' || typeof locks?.query !== 'function')
      return 'unknown';
    return restoring !== null ? 'busy' : null;
  }
  return async function acquireManagedWriters(scope, signal) {
    signal?.throwIfAborted();
    const unavailableNow = unavailable(scope);
    if (unavailableNow) return { status: unavailableNow };
    const limit = AbortSignal.timeout(wait);
    const stop = signal ? AbortSignal.any([signal, limit]) : limit;
    const stopped = Promise.withResolvers();
    let expired = 'unknown';
    const timeout = () => stopped.resolve(expired);
    stop.addEventListener('abort', timeout, { once: true });
    const bounded = (task) => Promise.race([task, stopped.promise]);
    try {
      if (history) {
        const unknown = await bounded(history());
        signal?.throwIfAborted();
        if (unknown !== false || stop.aborted) return { status: 'unknown' };
      }
      expired = 'busy';
      writes.close();
      const { granted, release, released } = exclusiveWriter(locks, stop);
      hold.drop();
      if ((await bounded(granted)) !== true) {
        void reopen();
        signal?.throwIfAborted();
        return { status: limit.aborted && !uncertain() ? 'busy' : 'unknown' };
      }
      const drop = () => {
        release();
        return reopen(released);
      };
      const check = async () => {
        stop.throwIfAborted();
        draining ??= Promise.resolve()
          .then(drain)
          .finally(() => {
            draining = null;
          });
        await draining;
        stop.throwIfAborted();
        if (!(await writes.settle(stop))) return 'busy';
        stop.throwIfAborted();
        expired = 'unknown';
        if (history && (await history())) return 'unknown';
        stop.throwIfAborted();
        return census(stop);
      };
      const status = await bounded(check()).catch(() => 'unknown');
      if (status === 'clear' && !stop.aborted) return { status: 'held', release: once(drop) };
      void drop();
      await bounded(released);
      signal?.throwIfAborted();
      return { status: status === 'busy' && !uncertain() ? 'busy' : 'unknown' };
    } finally {
      stop.removeEventListener('abort', timeout);
    }
  };
}

export function busyLock({ name }, tab, held) {
  if (typeof name !== 'string') return false;
  if (name.startsWith(TAB)) return name !== `${TAB}${tab}`;
  if (name === OWNER || name === WRITERS) return !held;
  return RUNS.includes(name);
}

export async function serviceClients(fetcher = globalThis.fetch, url = CLIENTS, signal) {
  try {
    const response = await fetcher(url, { cache: 'no-store', credentials: 'omit', signal });
    if (!response.ok || response.headers.get('x-served-from') !== 'sw') return null;
    const { windows, shared } = await response.json();
    return [windows, shared].every((n) => Number.isSafeInteger(n) && n >= 0)
      ? { windows, shared }
      : null;
  } catch {
    return null;
  }
}

export function recorded(storage) {
  try {
    if (storage.getItem(UNSETTLED) !== null) return true;
    const { length } = storage;
    if (!Number.isSafeInteger(length) || length < 0) return true;
    for (let i = 0; i < length; i++) {
      const key = storage.key(i);
      if (typeof key !== 'string' || key.startsWith(`${UNSETTLED}.`)) return true;
    }
    return false;
  } catch {
    return true;
  }
}

export function census({
  locks = globalThis.navigator?.locks,
  tab,
  clients = serviceClients,
  storage = null,
}) {
  return async (signal) => {
    if (recorded(storage)) return 'unknown';
    try {
      const { held, pending } = await locks.query();
      if (
        !Array.isArray(held) ||
        !Array.isArray(pending) ||
        ![...held, ...pending].every(
          (lock) =>
            typeof lock?.name === 'string' &&
            lock.name &&
            typeof lock.clientId === 'string' &&
            lock.clientId &&
            ['shared', 'exclusive'].includes(lock.mode)
        )
      )
        return 'unknown';
      const busy =
        held.some((lock) => busyLock(lock, tab, true)) ||
        pending.some((lock) => busyLock(lock, tab, false));
      if (busy) return 'busy';
      const seen = await clients(signal);
      if (!seen || ![seen.windows, seen.shared].every((n) => Number.isSafeInteger(n) && n >= 0))
        return 'unknown';
      return seen.windows > 0 || seen.shared > 0 ? 'busy' : 'clear';
    } catch {
      return 'unknown';
    }
  };
}

export function hostCutover({ ask, acquire, signal }) {
  const leases = new Set();
  let last = null;
  let cancelled = false;
  let confirmed = false;
  const hooks = {
    protocol: PROTOCOL,
    signal,
    async onBlocked(notice, attempt) {
      last = notice;
      const choice = await ask(notice, attempt);
      if (choice !== 'cancel') confirmed = true;
      else if (!attempt?.aborted && !signal?.aborted) cancelled = true;
      return choice;
    },
    async acquireManagedWriters(scope, abort) {
      const stop = abort && signal ? AbortSignal.any([abort, signal]) : (abort ?? signal);
      stop?.throwIfAborted();
      const lease = await acquire(scope, stop);
      if (stop?.aborted) {
        if (lease.status === 'held') await lease.release();
        stop.throwIfAborted();
      }
      if (lease.status !== 'held') return { status: lease.status };
      const release = once(async () => {
        leases.delete(release);
        await lease.release();
      });
      leases.add(release);
      return { status: 'held', release };
    },
  };
  return {
    hooks,
    cancelled: () => cancelled,
    confirmed: () => confirmed,
    notice: () => last,
    async settle() {
      for (const release of [...leases]) await release();
    },
  };
}

export const UNTOUCHED =
  'You cancelled the update. SLICC didn’t convert this storage. Reload to be asked again.';
export const KEPT_BOTH =
  'SLICC didn’t convert this storage. It left both folders and their metadata as they were. Reload to be asked again.';
export const STOPPED =
  'The kernel stopped before the conversion committed. SLICC didn’t convert this storage. Reload to be asked again.';

export function settledBefore(error) {
  return error?.name === 'AbortError' || error?.code === 'ECUTOVERUNAVAILABLE';
}

export function leftAlone(notice, cancelled) {
  if (notice?.reason === 'ambiguous-legacy-rename') return KEPT_BOTH;
  return cancelled ? UNTOUCHED : STOPPED;
}

export function untouched(doc, said, go) {
  const box = doc.createElement('main');
  box.dataset.refused = '';
  box.dataset.cutover = 'cancelled';
  const title = doc.createElement('h1');
  title.textContent = 'SLICC didn’t open its storage';
  const text = doc.createElement('p');
  text.textContent = said;
  const button = doc.createElement('button');
  button.type = 'button';
  button.textContent = 'Reload';
  button.addEventListener('click', () => go());
  box.append(title, text, button);
  doc.body.replaceChildren(box);
  return box;
}

export const INTERRUPTED =
  'SLICC doesn’t know whether the update finished. Don’t open this storage with an older version of SLICC. Reload so SLICC can check it again.';

export function interrupted(doc, error, go) {
  const box = doc.createElement('main');
  box.dataset.refused = '';
  box.dataset.cutover = 'interrupted';
  const title = doc.createElement('h1');
  title.textContent = 'SLICC stopped while updating its storage';
  const text = doc.createElement('p');
  text.textContent = INTERRUPTED;
  const why = doc.createElement('p');
  why.textContent = `${error?.name ?? 'Error'}: ${error?.message ?? String(error)}`.slice(0, 400);
  const button = doc.createElement('button');
  button.type = 'button';
  button.textContent = 'Reload';
  button.addEventListener('click', () => go());
  box.append(title, text, why, button);
  doc.body.replaceChildren(box);
  return box;
}

export const OPT_IN = 'sliccCutover';

function fixture(scope) {
  const origin = scope.location?.origin;
  return (
    /^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(origin) &&
    (!globalThis.location || globalThis.location.origin === origin)
  );
}

export function injected(scope = globalThis) {
  const mock = fixture(scope) && scope.sliccKernelDebug === true ? scope[MOCK] : null;
  return typeof mock === 'function' && mock.protocol === PROTOCOL ? mock : null;
}

export function live(scope = globalThis, library = null) {
  return (
    fixture(scope) &&
    scope.sliccKernelDebug === true &&
    scope[OPT_IN] === PROTOCOL &&
    library?.CUTOVER_PROTOCOL === PROTOCOL
  );
}

export function adapter(scope, library) {
  const mock = injected(scope);
  if (mock) return mock;
  return live(scope, library) ? (create) => create : null;
}

export function storageCutover({
  app,
  hold,
  tab,
  drain,
  go,
  scope = globalThis,
  doc = app?.ownerDocument ?? scope.document,
  locks = scope.navigator?.locks,
  clients = (signal) => serviceClients(scope.fetch?.bind(scope), CLIENTS, signal),
  storage = scope.localStorage,
  writes = own,
  wait = GRANT,
  library = null,
}) {
  return async function create(createKernel, options) {
    const wrap = adapter(scope, library);
    if (!wrap) return createKernel(options);
    const leaving = new AbortController();
    const gone = () => leaving.abort(new DOMException('the page went away', 'AbortError'));
    scope.addEventListener?.('pagehide', gone);
    const prompt = prompter({ app, doc });
    const host = hostCutover({
      ask: (notice, attempt) =>
        prompt.ask(
          describe(notice, scope.location?.host),
          attempt instanceof AbortSignal
            ? AbortSignal.any([leaving.signal, attempt])
            : leaving.signal
        ),
      acquire: managedWriters({
        locks,
        hold,
        drain,
        writes,
        wait,
        uncertain: () => recorded(storage),
        history: () => untrackedReset(scope.indexedDB),
        census: census({ locks, tab, clients, storage }),
      }),
      signal: leaving.signal,
    });
    try {
      const kernel = await wrap(createKernel)({ ...options, cutover: host.hooks });
      await host.settle();
      return kernel;
    } catch (error) {
      const known = settledBefore(error);
      if (known) await host.settle();
      if (known && (host.cancelled() || host.confirmed()))
        untouched(doc, leftAlone(host.notice(), host.cancelled()), go);
      else if (host.confirmed()) interrupted(doc, error, go);
      else throw error;
      return null;
    } finally {
      scope.removeEventListener?.('pagehide', gone);
      prompt.close();
    }
  };
}
