import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createLive } from '../../src/seed/live.js';
import {
  ATTACHMENT_LIMIT,
  budget,
  CANCELLED,
  composerCapture,
  NEAR,
  NEAR_AT,
  near,
} from '../../src/seed/recording.js';
import { captures, personal } from '../../src/seed/requests.js';

const MiB = 1024 * 1024;
const KiB = 1024;
const END = Symbol('end');
const zeros = new Map();
const bytes = (size) => {
  if (!zeros.has(size)) zeros.set(size, new Uint8Array(size));
  return zeros.get(size);
};

function recorder(signal, release = () => {}) {
  const queue = [];
  const waiters = [];
  const state = { fed: 0, read: 0, stops: 0, closed: false, waiting: false };
  let wake = () => {};
  const settle = () => {
    if (!state.waiting || queue.length) return;
    for (const resolve of waiters.splice(0)) resolve();
  };
  const push = (...items) => {
    queue.push(...items);
    wake();
  };
  const stream = new ReadableStream(
    {
      async pull(controller) {
        while (!queue.length) {
          state.waiting = true;
          settle();
          await new Promise((resolve) => {
            wake = resolve;
          });
          state.waiting = false;
        }
        const next = queue.shift();
        if (next === END) {
          state.closed = true;
          controller.close();
        } else if (next instanceof Error) controller.error(next);
        else {
          state.read += next;
          controller.enqueue(bytes(next));
        }
      },
    },
    { highWaterMark: 0 }
  );
  const take = {
    state,
    stream,
    signal,
    flush: 0,
    feed(size, count = 1) {
      state.fed += size * count;
      push(...Array.from({ length: count }, () => size));
      return take.idle();
    },
    idle: () =>
      new Promise((resolve) => {
        waiters.push(resolve);
        settle();
      }),
    end(flush = take.flush) {
      if (flush) state.fed += flush;
      push(...(flush ? [flush] : []), END);
    },
    fail(error) {
      push(error);
    },
  };
  signal.addEventListener(
    'abort',
    () => {
      state.stops += 1;
      release();
      take.end();
    },
    { once: true }
  );
  return take;
}

function rig(limits) {
  const posted = [];
  const channel = {
    onmessage: null,
    postMessage: (data) => posted.push(structuredClone(data)),
  };
  const live = createLive({
    channel,
    tab: 'tab-1',
    events: {},
    timers: { setTimeout: () => 0, clearTimeout: () => {} },
  });
  const heard = [];
  live.port.on('items', (list) => heard.push(...list.map((item) => item.label)));
  const on = { camera: true, microphone: true };
  const guard = captures({ live, agent: () => null, clicks: null, on: (what) => on[what] });
  const takes = [];
  const hook = {
    kinds: {},
    handle: async ({ signal, release }) => {
      const take = recorder(signal, release);
      takes.push(take);
      return take.stream;
    },
  };
  const port = composerCapture({
    audio: personal(hook, guard),
    video: personal(hook, guard, ({ ended }) => ({ release: ended })),
    active: () => true,
    ...(limits === undefined ? {} : { limits }),
  });
  const chip = () => {
    const items = live.port.items();
    assert.equal(items.length, 1, JSON.stringify(items));
    return items[0];
  };
  return {
    port,
    live,
    guard,
    on,
    heard,
    posted,
    takes,
    chip,
    elsewhere: () => posted.at(-1)?.list ?? [],
    stop: () => live.port.act(chip().id),
  };
}

const LABELS = {
  audio: ['Recording microphone', 'Recorded microphone'],
  video: ['Recording camera', 'Recorded camera'],
};
const warned = (kind) => `${LABELS[kind][0]} · ${NEAR}`;

async function recording(r, kind) {
  const recorded = await r.port.record(kind);
  const take = r.takes.at(-1);
  await take.idle();
  return { recorded, take };
}

function live(r, kind, label) {
  const chip = r.chip();
  assert.equal(chip.label, label);
  assert.equal(chip.endedAt, undefined);
  assert.equal(chip.action.label, 'Stop');
  assert.deepEqual(
    r.elsewhere().map((item) => item.label),
    [label],
    'the other tabs show the same chip'
  );
  assert.equal(chip.what, kind === 'video' ? 'with microphone' : '');
}

function ended(r, kind) {
  const chip = r.chip();
  assert.equal(chip.label, LABELS[kind][1]);
  assert.equal(typeof chip.endedAt, 'number');
  assert.equal(chip.action.label, 'Dismiss');
  assert.deepEqual(
    r.elsewhere().map((item) => item.label),
    [LABELS[kind][1]]
  );
}

test('a composer take warns near the effective attachment budget: spectrum’s 100 MiB or the agent port’s smaller file limit, from 90%', () => {
  assert.equal(ATTACHMENT_LIMIT, 100 * MiB);
  assert.equal(NEAR, 'Near the attachment limit');
  assert.equal(NEAR_AT, 0.9);
  assert.equal(budget(undefined), 100 * MiB);
  assert.equal(budget({}), 100 * MiB);
  assert.equal(budget({ image: MiB, text: MiB }), 100 * MiB);
  assert.equal(budget({ file: 8 * MiB, total: 10 * MiB }), 8 * MiB);
  assert.equal(budget({ file: 100 * MiB, total: 256 * MiB }), 100 * MiB);
  assert.equal(budget({ file: 200 * MiB }), 100 * MiB);
  for (const file of [-1, Number.NaN, Number.POSITIVE_INFINITY, '8', null])
    assert.equal(budget({ file }), 100 * MiB, String(file));
  assert.equal(near(0.9 * 8 * MiB - 1, 8 * MiB), false);
  assert.equal(near(0.9 * 8 * MiB, 8 * MiB), true);
  assert.equal(near(9 * MiB, 8 * MiB), true);
});

test('an ordinary composer take never shows the warning, and the person’s Stop attaches every byte and ends the chip', async () => {
  for (const kind of ['audio', 'video']) {
    const r = rig(() => ({ file: 8 * MiB }));
    const { recorded, take } = await recording(r, kind);
    await take.feed(64 * KiB, 20);
    live(r, kind, LABELS[kind][0]);
    take.flush = 10 * KiB;
    r.stop();
    const { blob, mimeType } = await recorded.finished;
    assert.equal(take.state.stops, 1);
    assert.equal(blob.size, 20 * 64 * KiB + 10 * KiB);
    assert.equal(blob.size, take.state.read);
    assert.equal(mimeType, kind === 'audio' ? 'audio/webm' : 'video/webm');
    assert.equal(blob.type, mimeType);
    ended(r, kind);
    assert.equal(
      r.heard.some((label) => label.includes(NEAR)),
      false
    );
  }
});

test('past 90% of the budget the chip says Near the attachment limit, in every tab, while the take keeps recording and taking chunks past the limit, until the person’s Stop finalizes all of it', async () => {
  const room = 8 * MiB;
  const chunk = 256 * KiB;
  for (const kind of ['video', 'audio']) {
    const r = rig(() => ({ file: room }));
    const { recorded, take } = await recording(r, kind);
    const below = Math.floor((NEAR_AT * room - 1) / chunk);
    await take.feed(chunk, below);
    live(r, kind, LABELS[kind][0]);
    await take.feed(chunk);
    assert.ok(take.state.read >= NEAR_AT * room, String(take.state.read));
    live(r, kind, warned(kind));
    await take.feed(chunk, room / chunk - below - 1);
    assert.equal(take.state.read, room);
    live(r, kind, warned(kind));
    await take.feed(chunk, room / chunk);
    assert.equal(take.state.read, 2 * room);
    live(r, kind, warned(kind));
    assert.equal(take.signal.aborted, false, 'seven stopped the take');
    assert.equal(take.state.stops, 0);
    assert.equal(take.state.closed, false);
    take.flush = chunk;
    r.stop();
    const { blob, name } = await recorded.finished;
    assert.equal(take.state.stops, 1);
    assert.equal(blob.size, 2 * room + chunk);
    assert.equal(blob.size, take.state.fed);
    assert.match(name, kind === 'video' ? /^video-/ : /^recording-/);
    ended(r, kind);
  }
});

test('a composer take that ends exactly at the budget is whole, and the warning it showed goes with its chip', async () => {
  const room = 8 * MiB;
  const chunk = 64 * KiB;
  const r = rig(() => ({ file: room }));
  const { recorded, take } = await recording(r, 'audio');
  await take.feed(chunk, room / chunk - 1);
  live(r, 'audio', warned('audio'));
  take.flush = chunk;
  r.stop();
  const { blob } = await recorded.finished;
  assert.equal(blob.size, room);
  assert.equal(blob.size, take.state.fed);
  ended(r, 'audio');
});

test('the warning follows the effective budget for every chunk: a limit that grows takes it away and one that shrinks brings it back', async () => {
  const chunk = 256 * KiB;
  let room = 8 * MiB;
  const r = rig(() => ({ file: room }));
  const { recorded, take } = await recording(r, 'video');
  await take.feed(chunk, Math.ceil((NEAR_AT * room) / chunk));
  live(r, 'video', warned('video'));
  room = 100 * MiB;
  await take.feed(chunk);
  live(r, 'video', LABELS.video[0]);
  room = 8 * MiB;
  await take.feed(chunk);
  live(r, 'video', warned('video'));
  recorded.cancel();
  await assert.rejects(recorded.finished, { name: 'AbortError', message: CANCELLED });
  assert.deepEqual(r.live.port.items(), []);
});

test('with no file limit from the agent port, a bigger one or a port that throws, the warning comes at 90 MiB; by default the limit is read from the page’s slicc-app model', async () => {
  const chunk = MiB;
  const asked = [];
  const app = { model: { agent: { attachmentLimits: () => ({ file: 8 * MiB }) } } };
  globalThis.document = {
    querySelector: (selector) => {
      asked.push(selector);
      return selector === 'slicc-app' ? app : null;
    },
  };
  const throwing = () => {
    throw new Error('no limits');
  };
  try {
    for (const [limits, room] of [
      [() => undefined, 100 * MiB],
      [() => ({ file: 200 * MiB }), 100 * MiB],
      [throwing, 100 * MiB],
      [undefined, 8 * MiB],
    ]) {
      const r = rig(limits);
      const { recorded, take } = await recording(r, 'audio');
      const below = Math.ceil((NEAR_AT * room) / chunk) - 1;
      await take.feed(chunk, below);
      live(r, 'audio', LABELS.audio[0]);
      await take.feed(chunk);
      live(r, 'audio', warned('audio'));
      recorded.cancel();
      await assert.rejects(recorded.finished, { name: 'AbortError', message: CANCELLED });
    }
    assert.ok(asked.length > 0 && asked.every((selector) => selector === 'slicc-app'));
  } finally {
    delete globalThis.document;
  }
});

test('after the warning, cancel discards the take and takes its chip away, and the next take starts without it', async () => {
  const room = 4 * MiB;
  const chunk = 256 * KiB;
  const r = rig(() => ({ file: room }));
  const first = await recording(r, 'video');
  await first.take.feed(chunk, room / chunk + 2);
  live(r, 'video', warned('video'));
  first.recorded.cancel();
  await assert.rejects(first.recorded.finished, { name: 'AbortError', message: CANCELLED });
  assert.deepEqual(r.live.port.items(), []);
  assert.deepEqual(r.elsewhere(), []);
  const next = await recording(r, 'audio');
  await next.take.feed(chunk);
  live(r, 'audio', LABELS.audio[0]);
  r.stop();
  assert.equal((await next.recorded.finished).blob.size, chunk);
  ended(r, 'audio');
});

test('after the warning, a switch turned off, a device that ends and a recorder that fails end the take as before, with no warning left', async () => {
  const room = 4 * MiB;
  const chunk = 256 * KiB;
  const over = room / chunk + 1;
  let r = rig(() => ({ file: room }));

  const off = await recording(r, 'audio');
  await off.take.feed(chunk, over);
  live(r, 'audio', warned('audio'));
  r.on.microphone = false;
  r.guard.off('microphone');
  await assert.rejects(off.recorded.finished, {
    name: 'NotAllowedError',
    message: "microphone capture is off in seven's settings",
  });
  assert.equal(off.take.state.stops, 1);
  assert.deepEqual(r.live.port.items(), []);
  assert.deepEqual(r.elsewhere(), []);

  r = rig(() => ({ file: room }));
  const gone = await recording(r, 'video');
  await gone.take.feed(chunk, over);
  live(r, 'video', warned('video'));
  gone.take.end(chunk);
  const { blob } = await gone.recorded.finished;
  assert.equal(gone.take.state.stops, 0);
  assert.equal(blob.size, (over + 1) * chunk);
  ended(r, 'video');

  r = rig(() => ({ file: room }));
  const broken = await recording(r, 'audio');
  await broken.take.feed(chunk, over);
  live(r, 'audio', warned('audio'));
  const failure = new Error('the recording failed');
  broken.take.fail(failure);
  await assert.rejects(broken.recorded.finished, failure);
  assert.deepEqual(r.live.port.items(), []);
  assert.deepEqual(r.elsewhere(), []);
});

test('a camera take whose chip ends at Stop, before its last chunks are read, never shows the warning on the ended chip, even when those chunks pass 90%', async () => {
  const room = 8 * MiB;
  const chunk = 256 * KiB;
  const r = rig(() => ({ file: room }));
  const { recorded, take } = await recording(r, 'video');
  await take.feed(chunk, Math.floor((NEAR_AT * room) / chunk) - 1);
  live(r, 'video', LABELS.video[0]);
  take.flush = 2 * chunk;
  r.stop();
  const { blob } = await recorded.finished;
  assert.ok(blob.size >= NEAR_AT * room, String(blob.size));
  assert.equal(blob.size, take.state.fed);
  ended(r, 'video');
  assert.equal(
    r.heard.some((label) => label.includes(NEAR)),
    false
  );
});
