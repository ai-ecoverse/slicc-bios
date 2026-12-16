import { nudge } from './activate.js';
import { told } from './tabs.js';

const DISMISSED = 'slicc-os.notices.dismissed';

export function undismiss(id, storage = localStorage) {
  try {
    const kept = JSON.parse(storage.getItem(DISMISSED) ?? '[]');
    if (!Array.isArray(kept) || !kept.includes(id)) return false;
    storage.setItem(DISMISSED, JSON.stringify(kept.filter((item) => item !== id)));
    return true;
  } catch {
    return false;
  }
}

export function createNotices({ storage = localStorage } = {}) {
  const listeners = new Set();
  const handlers = new Map();
  let notices = [];
  const session = new Set();
  const dismissed = () => {
    try {
      return new Set(JSON.parse(storage.getItem(DISMISSED) ?? '[]'));
    } catch {
      return new Set();
    }
  };
  const emit = () => {
    for (const listener of [...listeners]) told('notices', listener, notices);
  };
  const drop = (id) => {
    if (!notices.some((notice) => notice.id === id)) return;
    notices = notices.filter((notice) => notice.id !== id);
    handlers.delete(id);
    emit();
  };
  return {
    on(type, listener) {
      if (type !== 'notices') return () => {};
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    list: () => notices,
    show(notice, handler) {
      if (session.has(notice.id) || dismissed().has(notice.id)) return false;
      const at = notices.findIndex((item) => item.id === notice.id);
      notices = at < 0 ? [...notices, notice] : notices.with(at, notice);
      handlers.set(notice.id, handler);
      emit();
      return true;
    },
    remove(id) {
      session.delete(id);
      drop(id);
    },
    async act(id, action) {
      const handler = handlers.get(id);
      if (!handler) throw new Error('This notice is gone.');
      await handler(action);
    },
    dismiss(id) {
      if (notices.find((notice) => notice.id === id)?.session) session.add(id);
      else storage.setItem(DISMISSED, JSON.stringify([...dismissed(), id]));
      drop(id);
    },
  };
}

const blocked = new WeakMap();
const BLOCK_NOTICE = 'guard-navigation';
const BLOCK_REASONS = new Set([
  'failed-proof',
  'legacy-link',
  'protected',
  'callback',
  'unknown-destination',
]);

export function showBlockedNavigation(host, reason, confirmed) {
  const notices = globalThis.document?.querySelector('slicc-app')?.model?.notices;
  if (!notices || !BLOCK_REASONS.has(reason)) return;
  const named =
    typeof host === 'string' && /^(?:[a-z\d.-]{1,253}|\[[\da-f:.]{2,45}\])$/i.test(host);
  const where = named ? `to ${host}` : 'to an unknown destination';
  const advice =
    reason === 'legacy-link'
      ? ' Update the SLICC app, or use slicc CLI 1.94.0 or later, then reconnect and retry.'
      : '';
  const body = confirmed
    ? `Seven’s guard blocked navigation ${where} (${reason}).${advice}`
    : `Seven’s guard asked to block navigation ${where} (${reason}), but the browser did not confirm it.${advice}`;
  const current = blocked.get(notices);
  if (current) {
    current.next = body;
    return;
  }
  const burst = {};
  blocked.set(notices, burst);
  const show = (text) => {
    burst.next = null;
    setTimeout(() => {
      try {
        if (burst.next && burst.next !== text) return show(burst.next);
        blocked.delete(notices);
        notices.remove(BLOCK_NOTICE);
      } catch {}
    }, 6000).unref?.();
    notices.show({
      id: BLOCK_NOTICE,
      title: 'Browser navigation',
      body: text,
      tone: 'warning',
      session: true,
      actions: [],
    });
  };
  show(body);
}

export function agentInstalling(from, to) {
  return {
    id: `agent:installing:${to}`,
    tone: 'info',
    title: from ? 'SLICC is updating its agent' : 'SLICC is installing its agent',
    body: `The chat starts once agent ${to} is installed.`,
    actions: [{ id: 'show-updates', label: 'Open Install / Update' }],
  };
}

export const startingLine = (from) =>
  from ? 'SLICC is updating its agent.' : 'SLICC is installing its agent.';

export const LAUNCHING = 'SLICC is starting its agent.';

export const RELOAD_FIRST = 'Reload this tab to reach the new agent.';

function lines(initial = null) {
  const listeners = new Set();
  let line = initial;
  return {
    held: () => line,
    on(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    take(next) {
      if (next === line) return;
      line = next;
      for (const listener of [...listeners]) told('composer', listener, line);
    },
  };
}

export function holdComposer(initial = null) {
  const { take, ...source } = lines(initial);
  return { ...source, hold: (line) => take(line) };
}

export function mirrorHold(os, tabs) {
  const listeners = new Set();
  let held = null;
  let shown = null;
  let off = null;
  const line = () => (held && tabs.state().skew ? RELOAD_FIRST : held);
  const settle = () => {
    const next = line();
    if (next === shown) return;
    shown = next;
    for (const listener of [...listeners]) told('composer', listener, next);
  };
  const heard = (next) => {
    held = next;
    settle();
  };
  os.on('held', heard);
  void os.call('held').then(heard, () => undefined);
  return {
    held: line,
    on(listener) {
      if (!off) {
        shown = line();
        off = tabs.on('tabs', settle);
      }
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
        if (listeners.size || !off) return;
        off();
        off = null;
      };
    },
  };
}

export function heldAgent(agent, source) {
  return new Proxy(agent, {
    get(target, key) {
      if (key === 'starting') return () => source.held();
      if (key === 'on')
        return (type, listener) =>
          type === 'starting' ? source.on(listener) : target.on(type, listener);
      const value = Reflect.get(target, key, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}

export const REPAIRED = 'slicc-bios.repaired';

export function reportRepairs(notices, storage = localStorage) {
  const paths = JSON.parse(storage.getItem(REPAIRED) ?? '[]');
  storage.removeItem(REPAIRED);
  if (!paths.length) return false;
  const what =
    paths.length === 1
      ? `SLICC’s file ${paths[0]} changed after SLICC installed it.`
      : `${paths.length} of SLICC’s files, such as ${paths[0]}, changed after SLICC installed them.`;
  return notices.show(
    {
      id: `repaired:${Date.now()}`,
      tone: 'warning',
      title: 'SLICC’s files were changed',
      body: `${what} SLICC didn’t run the changed code and put back the files it installed.`,
      actions: [],
    },
    () => {}
  );
}

export const STOPPED = 'slicc-bios.stopped';

export function reportStopped(notices, storage = localStorage, worker = navigator.serviceWorker) {
  const show = (path) =>
    notices.show(
      {
        id: `stopped:${path}`,
        tone: 'warning',
        title: 'SLICC stopped restoring a file',
        body: `SLICC keeps finding ${path} changed. It stopped restoring it and won’t run it. Something on this computer may be changing SLICC’s files.`,
        actions: [],
      },
      () => {}
    );
  const known = () => JSON.parse(storage.getItem(STOPPED) ?? '[]');
  worker?.addEventListener('message', ({ data }) => {
    const path = data?.integrity?.stopped;
    if (!path) return;
    storage.setItem(STOPPED, JSON.stringify([...new Set([...known(), path])]));
    show(path);
  });
  for (const path of known()) show(path);
}

export const WAITING = 'sw-waiting';
export const SETTLE_MS = 10000;
export const POLL_MS = 2000;

function shown(href, origin) {
  const url = new URL(href);
  return url.origin === origin ? url.pathname : `${url.host}${url.pathname}`;
}

export function waitingNotice({ here, others, origin }) {
  const body = here.length
    ? `This tab is still loading ${shown(here[0], origin)} with the old version. Reload to apply the update; that load stops.`
    : others.length
      ? `Another SLICC tab is still loading ${shown(others[0], origin)} with the old version. Close or reload that tab to apply the update.`
      : 'Reload to apply the update.';
  return {
    tone: 'info',
    title: 'SLICC updated',
    body,
    actions: here.length || !others.length ? [{ id: 'reload', label: 'Reload' }] : [],
  };
}

export function watchWaiting({
  registration,
  board,
  notices,
  reload,
  container = navigator.serviceWorker,
  origin = location.origin,
  every = setInterval,
  now = Date.now,
  settle = SETTLE_MS,
  poll = POLL_MS,
  wake = nudge,
}) {
  let worker = null;
  let woken = null;
  let since = null;
  let asked = null;
  let answered = false;
  let mine = [];
  let holders = [];
  let showing = null;
  const owning = () => board.owner()?.tab === board.id;
  const held = () => since !== null && now() - since >= settle;
  const known = () => answered || (asked !== null && now() - asked >= settle);
  const hide = () => {
    if (showing) notices.remove(showing);
    showing = null;
  };
  const render = () => {
    if (!held() || !owning() || !known()) return hide();
    const others = holders.filter(({ tab }) => tab !== board.id).flatMap(({ holds }) => holds);
    const id = `${WAITING}:${since}`;
    if (showing && showing !== id) hide();
    showing = id;
    notices.show({ id, ...waitingNotice({ here: mine, others, origin }) }, (action) => {
      if (action === 'reload') reload();
    });
  };
  const report = (list) => {
    if (list.length === mine.length && list.every((url, i) => url === mine[i])) return;
    mine = list;
    board.hold(list);
  };
  board.on('holders', (list) => {
    holders = list;
    render();
  });
  container?.addEventListener('message', ({ data }) => {
    if (!held() || !Array.isArray(data?.streams)) return;
    answered = true;
    report(data.streams.map(({ url }) => url));
    render();
  });
  let busy = false;
  const tick = async () => {
    if (busy) return;
    busy = true;
    try {
      const waiting = registration.waiting;
      if (waiting !== worker) {
        worker = waiting;
        since = waiting ? now() : null;
        asked = null;
        answered = false;
      }
      if (waiting && woken !== waiting && now() - since >= poll) {
        woken = waiting;
        await wake(registration);
      }
      if (!held()) report([]);
      else if (container?.controller) {
        asked ??= now();
        container.controller.postMessage({ streams: 'mine' });
      } else {
        answered = true;
        report([]);
      }
      render();
    } finally {
      busy = false;
    }
  };
  every(() => void tick(), poll);
  return { tick };
}
