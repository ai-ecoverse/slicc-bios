import { createClicks, waitingLine } from '../../src/seed/clicks.js';
import { createLive } from '../../src/seed/live.js';
import {
  audioPrompts,
  capturePrompts,
  captures,
  plugged,
  UNANSWERED,
} from '../../src/seed/requests.js';
import { createSwitches, switchedOff } from '../../src/seed/switches.js';
import { deviceGroups } from '../../src/seed/users.js';

await deviceGroups({
  users: {
    mode: 'enforce',
    list: async () => [
      { name: 'cone', uid: 1000 },
      { name: 'scoop-a', uid: 1001 },
    ],
  },
  groups: { add: async () => {}, addMember: async () => {} },
});

export const CONE = { uid: 1000, tag: JSON.stringify({ kind: 'agent', agentId: 'cone:cone' }) };

export const SCOOP = { uid: 1001, tag: JSON.stringify({ kind: 'agent', agentId: 'scoop:a' }) };

export const TERMINAL = { uid: 0, tag: JSON.stringify({ kind: 'user', where: 'terminal:2' }) };

export const GUEST = { ...CONE, tags: [CONE.tag, 'slicc-taint:guest-seat-1'] };

export const OTHER_GUEST = { ...CONE, tags: [CONE.tag, 'slicc-taint:guest-seat-2'] };

export const STILL = { type: 'image/png' };

export const TAKE = { type: 'video/webm' };

export const CHOOSE = waitingLine('choose what to share');

function watched(promise) {
  const seen = { state: 'pending' };
  promise.then(
    (value) => Object.assign(seen, { state: 'resolved', value }),
    (error) =>
      Object.assign(seen, { state: 'rejected', name: error?.name, error: error?.message ?? error })
  );
  return seen;
}

export const off = (what) => ({
  state: 'rejected',
  name: 'NotAllowedError',
  error: switchedOff(what),
});

export function memory() {
  const kept = new Map();
  return {
    getItem: (key) => kept.get(key) ?? null,
    setItem: (key, value) => kept.set(key, String(value)),
  };
}

function idle() {
  return { setTimeout: () => 0, clearTimeout: () => {} };
}

function lone() {
  return { onmessage: null, postMessage() {} };
}

export function tabs() {
  const open = new Set();
  return () => {
    const end = {
      onmessage: null,
      postMessage(data) {
        for (const other of open)
          if (other !== end) {
            const copy = structuredClone(data);
            setImmediate(() => other.onmessage?.({ data: copy }));
          }
      },
    };
    open.add(end);
    return end;
  };
}

export function seven({
  tab = 'tab-1',
  channel = lone(),
  storage = memory(),
  agent = async () => 'once',
  running = () => ({}),
  timers = idle(),
  clicking = idle(),
  label = async () => undefined,
  permission = async () => 'prompt',
} = {}) {
  const events = new EventTarget();
  const switches = createSwitches({ storage, events });
  const clicks = createClicks({
    channel,
    tab,
    events: {},
    notice: () => () => {},
    timers: clicking,
  });
  const live = createLive({ channel: lone(), tab, events: {}, timers: idle() });
  const seen = { shown: [], ended: [], chips: [], handled: [], gestures: 0 };
  clicks.port.on('approvals', (list) => seen.shown.push(list.map((item) => item.id)));
  clicks.port.on('ended', (event) => seen.ended.push(event));
  live.port.on('items', (list) =>
    seen.chips.push(list.map(({ id, endedAt }) => (endedAt ? `${id} ended` : id)))
  );
  const guard = captures({
    agent: () => ({ approveCapture: agent }),
    on: (what) => capturable[what].on(),
    clicks,
    live,
    active: () => false,
    permission,
    label,
    timers,
  });
  const capturable = Object.fromEntries(
    ['camera', 'microphone', 'screen'].map((key) => [
      key,
      switches.add({ key, label: key, off: () => guard.off(key) }),
    ])
  );
  const handlers = plugged(
    {
      kinds: { 'capture.screen': {}, 'capture.camera': {}, 'audio.record': {} },
      handle: (request) => {
        seen.handled.push(request.kind);
        return running(request);
      },
    },
    { ...capturePrompts, 'audio.record': audioPrompts['audio.record'] },
    undefined,
    guard
  );
  const request = (kind, options, stamp) => {
    const lines = [];
    const program = new AbortController();
    const asked = watched(
      handlers[kind](
        {
          kind,
          options,
          stamp,
          signal: program.signal,
          progress: (line) => lines.push(line),
        },
        {
          gesture: async () => {
            seen.gestures += 1;
          },
        }
      )
    );
    return { asked, lines, abort: (reason) => program.abort(reason) };
  };
  const ids = () => clicks.port.list().map((item) => item.id);
  return {
    switches: switches.port,
    clicks: clicks.port,
    live: live.port,
    events,
    seen,
    handlers,
    request,
    ids,
  };
}

export const unanswered = { state: 'rejected', name: 'NotAllowedError', error: UNANSWERED };

export const allowed = { state: 'resolved', value: {} };
