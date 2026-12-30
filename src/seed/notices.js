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
      const notice = notices.find((notice) => notice.id === id);
      if (notice?.session) session.add(id);
      else
        storage.setItem(DISMISSED, JSON.stringify([...dismissed(), ...(notice?.covers ?? [id])]));
      drop(id);
    },
    dismissed: (id) => dismissed().has(id),
    forget(over) {
      const kept = [...dismissed()];
      const left = kept.filter((id) => !over(id));
      if (left.length < kept.length) storage.setItem(DISMISSED, JSON.stringify(left));
    },
  };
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

export const START_FAILED = 'agent:start';

export function agentRefused({ plain, actions = [] }) {
  if (!actions.includes('reload'))
    return {
      id: 'agent:older',
      tone: 'warning',
      title: 'SLICC didn’t start the agent',
      body: plain,
      actions: [],
    };
  return {
    id: START_FAILED,
    tone: 'warning',
    title: 'SLICC couldn’t start the agent',
    body: plain,
    actions: [{ id: 'reload', label: 'Reload' }],
    session: true,
  };
}

export const NO_ROOM = {
  id: 'storage-full',
  tone: 'warning',
  title: 'This browser’s storage is full',
  body: 'SLICC can’t save anything until you delete files you don’t need, in the terminal or in Files, and reload.',
  actions: [],
  session: true,
};

export const startingLine = (from) =>
  from ? 'SLICC is updating its agent.' : 'SLICC is installing its agent.';

export const LAUNCHING = 'SLICC is starting its agent.';

export const MOVING = 'SLICC is moving guests’ folders.';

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

const LEFT_ONE = 'left-rename:';
const LEFT_MANY = 'left-renames';
const LEFT_EACH = 3;
const LONG_NAME = 60;
const NAME_HEAD = 40;
const UNSAFE_NAME = /[\p{Cc}\p{Zl}\p{Zp}\u202a-\u202e\u2066-\u2069]/gu;

function short(path) {
  const chars = [...path.replace(UNSAFE_NAME, '\ufffd')];
  if (chars.length <= LONG_NAME) return chars.join('');
  return `${chars.slice(0, NAME_HEAD).join('')}…${chars.slice(NAME_HEAD + 1 - LONG_NAME).join('')}`;
}

const quoted = (path) => `“${short(path)}”`;
const both = (paths) => paths.map(quoted).join(' and ');

function leftIn(table) {
  const seen = new Map();
  return table.flatMap(({ target, leftRenames = [] }) =>
    leftRenames.map(({ from, to, left }) => {
      const key = JSON.stringify([target, from, to]);
      const time = (seen.get(key) ?? 0) + 1;
      seen.set(key, time);
      const id = `${LEFT_ONE}${JSON.stringify([target, from, to, time])}`;
      return { id, target, from, to, left };
    })
  );
}

const within = (target) => (path) => path.slice(target.length + 1);

function oneNotice({ id, target, left, ...names }, kind) {
  const inside = within(target);
  const [from, to] = [inside(names.from), inside(names.to)];
  const kept = left.map(inside);
  const renaming = `SLICC couldn’t finish renaming ${quoted(from)}${to === from ? '' : ` to ${quoted(to)}`}`;
  if (kept.length < 2)
    return {
      id,
      title: `A rename in ${short(target)} didn’t finish`,
      body: `${renaming}. The ${kind} is now at ${both(kept)}.`,
    };
  const named = kept.every((path) => path === from || path === to);
  return {
    id,
    title: `Two copies of a ${kind} in ${short(target)}`,
    body: `${renaming}, so it kept ${named ? 'both' : both(kept)}. They can differ: compare them, then delete the one you don’t need.`,
  };
}

function manyNotice(renames) {
  const [{ target }] = renames;
  const together = renames.every((rename) => rename.target === target);
  const inside = together ? within(target) : (path) => path;
  const some = renames.slice(0, LEFT_EACH).map(({ left }) => both(left.map(inside)));
  return {
    id: LEFT_MANY,
    title: `${renames.length} renames in ${together ? short(target) : 'mounted folders'} didn’t finish`,
    body: `SLICC kept what it found under the old and the new names: ${some.join(', ')}, and ${renames.length - LEFT_EACH} more. Compare each pair, then delete the copies you don’t need.`,
    covers: renames.map(({ id }) => id),
  };
}

export function reportLeft(notices) {
  const shown = new Map();
  const kinds = new Map();

  async function kindOf(fs, { id, left }) {
    if (!kinds.has(id)) {
      const stat = await fs.stat(left[0]).catch(() => null);
      kinds.set(id, stat?.isDirectory === false ? 'file' : 'folder');
    }
    return kinds.get(id);
  }

  async function report(table, fs) {
    const listed = leftIn(table);
    const ids = new Set(listed.map(({ id }) => id));
    const ready = new Set(table.filter(({ state }) => state === 'ok').map(({ target }) => target));
    notices.forget(
      (id) =>
        id.startsWith(LEFT_ONE) &&
        !ids.has(id) &&
        ready.has(JSON.parse(id.slice(LEFT_ONE.length))[0])
    );
    const open = listed.filter(({ id }) => !notices.dismissed(id));
    const next =
      open.length > LEFT_EACH
        ? [manyNotice(open)]
        : await Promise.all(
            open.map(async (rename) => oneNotice(rename, await kindOf(fs, rename)))
          );
    const now = new Set(next.map(({ id }) => id));
    for (const id of [...shown.keys()]) {
      if (now.has(id)) continue;
      shown.delete(id);
      notices.remove(id);
    }
    for (const notice of next) {
      const text = JSON.stringify(notice);
      if (shown.get(notice.id) === text) continue;
      shown.set(notice.id, text);
      notices.show({ ...notice, tone: 'warning', actions: [] }, () => {});
    }
  }

  return (kernel, fs) =>
    kernel
      .mounts()
      .then((table) => report(table, fs))
      .catch((error) => console.warn(`left renames: ${error.message}`));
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
