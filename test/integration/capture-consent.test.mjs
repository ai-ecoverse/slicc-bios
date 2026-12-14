import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { boot, ready, run, screen, shows } from './bios.mjs';
import { launch } from './chrome.mjs';
import { shoot } from './shots.mjs';

const chrome = await launch({ tools: false });
after(() => chrome.close());

const faux = () => {
  globalThis.sliccKernelDebug = true;
  window.faux = { answer: 'once', seen: [], held: [], aborted: [] };
  globalThis.sliccCaptureAgent = {
    approveCapture: async (request, options) => {
      window.faux.seen.push({
        kind: request.kind,
        options: request.options,
        tag: request.stamp?.tag ?? null,
        tags: request.stamp?.tags ?? [],
        users: request.stamp?.users ?? null,
        label: request.label ?? null,
        signal: options?.signal instanceof AbortSignal,
      });
      options?.signal?.addEventListener('abort', () =>
        window.faux.aborted.push(options.signal.reason?.message ?? null)
      );
      const { answer } = window.faux;
      if (answer === 'hold') return new Promise((resolve) => window.faux.held.push(resolve));
      if (answer === 'slow')
        return new Promise((resolve) => setTimeout(() => resolve('once'), 3000));
      if (answer === 'EAGAIN')
        throw Object.assign(new Error('the agent is restarting'), { code: 'EAGAIN' });
      return answer;
    },
  };
  window.deep = (selector) => {
    const walk = (root) => {
      const found = root.querySelector(selector);
      if (found) return found;
      for (const element of root.querySelectorAll('*')) {
        const inner = element.shadowRoot && walk(element.shadowRoot);
        if (inner) return inner;
      }
      return null;
    };
    return walk(document);
  };
  window.clickItems = () =>
    document
      .querySelector('slicc-app')
      ?.model?.approvals?.list()
      .filter((item) => item.kind === 'click') ?? [];
  window.chips = () =>
    [...(window.deep('[data-surface="live"]')?.querySelectorAll('[data-id]') ?? [])].map((chip) =>
      chip.textContent.replace(/\s+/g, ' ').trim()
    );
  window.prompted = 0;
  const showModal = HTMLDialogElement.prototype.showModal;
  HTMLDialogElement.prototype.showModal = function (...args) {
    if (this.getRootNode()?.host?.localName === 'slicc-confirm') window.prompted += 1;
    return showModal.apply(this, args);
  };
  window.micState = 'granted';
  const query = navigator.permissions.query.bind(navigator.permissions);
  navigator.permissions.query = (descriptor) =>
    descriptor?.name === 'microphone'
      ? Promise.resolve({ state: window.micState })
      : query(descriptor);
  window.recognitions = 0;
  window.SpeechRecognition = class {
    constructor() {
      window.recognitions += 1;
    }
    start() {}
    stop() {
      this.onend?.();
    }
    abort() {
      this.onend?.();
    }
  };
  window.recorders = [];
  const Recorder = MediaRecorder;
  window.MediaRecorder = class extends Recorder {
    constructor(...args) {
      super(...args);
      const seen = { recorder: this, chunks: 0 };
      window.recorders.push(seen);
      this.addEventListener('dataavailable', (event) => {
        if (event.data?.size) seen.chunks += 1;
      });
    }
  };
  window.take = () => ({
    recorders: window.recorders.length,
    chunks: window.recorders.at(-1)?.chunks ?? 0,
    recorder: window.recorders.at(-1)?.recorder.state ?? 'none',
  });
  window.displays = [];
  window.mics = [];
  Object.defineProperty(navigator.mediaDevices, 'getDisplayMedia', {
    configurable: true,
    value: async () => {
      window.displays.push({ active: navigator.userActivation.isActive });
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 64;
      const context = canvas.getContext('2d');
      const paint = () => {
        context.fillStyle = `hsl(${Date.now() % 360} 60% 50%)`;
        context.fillRect(0, 0, 64, 64);
      };
      paint();
      const timer = setInterval(paint, 50);
      const stream = canvas.captureStream(10);
      const [track] = stream.getVideoTracks();
      const stop = track.stop.bind(track);
      track.stop = () => {
        clearInterval(timer);
        stop();
      };
      track.getCaptureHandle = () =>
        window.handle ?? { handle: 'ordinary', origin: 'https://example.test' };
      window.displayTrack = track;
      return stream;
    },
  });
  Object.defineProperty(navigator.mediaDevices, 'getUserMedia', {
    configurable: true,
    value: async () => {
      window.mics.push({ active: navigator.userActivation.isActive });
      const context = new AudioContext();
      const tone = context.createOscillator();
      const out = context.createMediaStreamDestination();
      tone.connect(out);
      tone.start();
      return out.stream;
    },
  });
};

async function seven(t, page = null) {
  const opened = page ?? (await chrome.page(t));
  await opened.init(faux);
  await boot(opened);
  return opened;
}

const answer = (page, value) =>
  page.evaluate((value) => {
    window.faux.answer = value;
  }, value);

async function pressDeep(page, selector) {
  const ready = (selector) => {
    const button = window.deep(selector);
    const box = button?.getBoundingClientRect();
    let owner = button;
    while (owner && typeof owner.arming !== 'number')
      owner = owner.parentElement ?? owner.getRootNode()?.host;
    const arming = owner?.arming ?? 500;
    const x = box ? box.x + box.width / 2 : 0;
    const y = box ? box.y + box.height / 2 : 0;
    let hit = box?.width > 0 ? document.elementFromPoint(x, y) : null;
    while (hit?.shadowRoot) {
      const inner = hit.shadowRoot.elementFromPoint(x, y);
      if (!inner || inner === hit) break;
      hit = inner;
    }
    const within = (outer, node) => {
      for (let at = node; at; at = at.parentNode ?? at.host) if (at === outer) return true;
      return false;
    };
    const on = !!hit && (within(button, hit) || within(hit, button));
    const key = [
      selector,
      button?.disabled,
      button?.textContent,
      box?.x,
      box?.y,
      box?.width,
      box?.height,
    ].join();
    const now = performance.now();
    if (window.settled?.key !== key) window.settled = { key, since: now };
    const stable = now - window.settled.since;
    window.pressing = {
      found: !!button,
      box: box && [box.x, box.y, box.width, box.height].map(Math.round),
      hit: hit
        ? `${hit.localName}${hit.dataset?.action ? `[data-action=${hit.dataset.action}]` : ''}`
        : null,
      on,
      stable: Math.round(stable),
      arming,
    };
    return box?.width > 0 && on && stable >= arming + 100;
  };
  await page.evaluate(() => {
    window.settled = null;
  });
  try {
    await page.until(ready, selector);
  } catch (error) {
    const seen = await page.evaluate(() => window.pressing);
    assert.fail(
      `waited for ${selector} to be the hit target at its centre with its rect unchanged for the arming time, and saw ${JSON.stringify(seen)}: ${error.message}`
    );
  }
  const { x, y } = await page.evaluate((selector) => {
    const box = window.deep(selector).getBoundingClientRect();
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  }, selector);
  for (const type of ['mousePressed', 'mouseReleased'])
    await page.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 });
}

const CLICK = 'dialog[data-kind="click"]';

const early = (page) =>
  page.within(5000, () => window.earlyState()).then(JSON.stringify, (error) => error.message);

async function closing(page, what, ready, ms = 30000) {
  try {
    return await page.within(ms, ready);
  } catch (error) {
    assert.fail(`waited ${ms / 1000} s for ${what} and saw ${await early(page)}: ${error.message}`);
  }
}

async function printed(page, text, what) {
  try {
    await shows(page, text, 60000);
  } catch (error) {
    assert.fail(`waited for ${what} and saw ${await early(page)}: ${error.message}`);
  }
}

async function recording(page) {
  try {
    await page.within(10000, () => {
      const { recorder, chunks } = window.take();
      return recorder === 'recording' && chunks >= 1;
    });
  } catch {
    const seen = await page.evaluate(() => window.take());
    assert.fail(
      `waited 10 s for the screen recorder's first chunk while recording, and saw ${seen.recorders} recorders, the last ${seen.recorder} with ${seen.chunks} chunks`
    );
  }
}

async function pressConfirm(page, which) {
  await page.until((which) => {
    const walk = (root) => {
      for (const element of root.querySelectorAll('*')) {
        if (element.localName === 'slicc-confirm') return element;
        const inner = element.shadowRoot && walk(element.shadowRoot);
        if (inner) return inner;
      }
      return null;
    };
    window.confirmed = walk(document);
    return !!window.confirmed?.shadowRoot?.querySelector(`[data-${which}]`);
  }, which);
  const { x, y } = await page.evaluate((which) => {
    const box = window.confirmed.shadowRoot
      .querySelector(`[data-${which}]`)
      .getBoundingClientRect();
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  }, which);
  for (const type of ['mousePressed', 'mouseReleased'])
    await page.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 });
}

test('with the agent answering once, a typed screencapture records with no dialog, and a background one shows only the click item, whose action runs the picker inside the click', async (t) => {
  const page = await seven(t);
  await run(page, 'screencapture -x /tmp/typed.png; echo "typed $?"');
  await shows(page, 'typed 0');
  assert.deepEqual(await page.evaluate(() => window.clickItems()), []);
  const [typed] = await page.evaluate(() => window.faux.seen);
  assert.equal(typed.kind, 'capture.screen');
  assert.equal(typed.signal, true);
  assert.match(typed.tag, /"where":"terminal:/);

  await run(page, 'sleep 8; screencapture -x /tmp/background.png; echo "background $?"');
  await page.until(() => window.clickItems().length === 1);
  const [item] = await page.evaluate(() => window.clickItems());
  assert.equal(item.subject, 'capture');
  assert.equal(item.what, 'screen');
  assert.equal(item.here, true);
  assert.equal(item.action, 'Choose what to share');
  assert.equal(item.title, 'Choose what to share?');
  assert.match(
    item.body,
    /A program asks seven to capture your screen\. You pick what to share next\./
  );
  assert.ok(item.expiresAt - item.createdAt === 300000);
  await shows(page, "waiting for a click in seven's tab: choose what to share");
  assert.equal(await page.evaluate(() => window.displays.length), 1);
  await shoot(page, 'capture-click-item');
  await pressDeep(page, `${CLICK} [data-action="once"]`);
  await shows(page, 'background 0');
  assert.deepEqual(await page.evaluate(() => window.displays), [
    { active: true },
    { active: true },
  ]);
  assert.deepEqual(await page.evaluate(() => window.clickItems()), []);
  assert.equal(await page.evaluate(() => window.prompted), 0);
  assert.deepEqual(page.errors, []);
});

test('a microphone recording asks for a click only while the browser would prompt, and a blocked one fails at once', async (t) => {
  const page = await seven(t);
  const record = (name) =>
    `sleep 8; exec 3<>/dev/embedder; printf '%s\\n' '{"kind":"audio.record","seconds":1}' >&3; cat <&3 > /dev/null; echo "${name} $?"; exec 3<&-`;
  await run(page, record('granted'));
  await shows(page, 'granted 0', 60000);
  assert.deepEqual(await page.evaluate(() => window.clickItems()), []);

  await page.evaluate(() => {
    window.micState = 'prompt';
  });
  await run(page, record('prompt'));
  await page.until(() => window.clickItems().length === 1);
  const [item] = await page.evaluate(() => window.clickItems());
  assert.equal(item.action, 'Allow microphone');
  assert.equal(item.what, 'microphone');
  await pressDeep(page, `${CLICK} [data-action="once"]`);
  await shows(page, 'prompt 0', 60000);
  assert.equal(await page.evaluate(() => window.mics.at(-1).active), true);

  await page.evaluate(() => {
    window.micState = 'denied';
  });
  await run(page, record('denied'));
  await shows(page, 'microphone permission is blocked for this site');
  await shows(page, 'denied 1');
  assert.equal(await page.evaluate(() => window.mics.length), 2);
  assert.equal(await page.evaluate(() => window.prompted), 0);
  assert.deepEqual(page.errors, []);
});

test('a deny with a message reaches the program as EACCES with that message, EAGAIN shows seven’s own prompt, and Cancel on the click item refuses', async (t) => {
  const page = await seven(t);
  await answer(page, { answer: 'deny', message: 'capture: denied by the approval judge: not now' });
  await run(
    page,
    `printf '%s\\n' '{"kind":"capture.screen","type":"image/png"}' | cat > /dev/embedder; echo "denied $?"`
  );
  await shows(page, 'capture: denied by the approval judge: not now');
  await shows(page, 'denied 1');
  assert.equal(await page.evaluate(() => window.displays.length), 0);

  await answer(page, 'EAGAIN');
  await run(page, 'sleep 8; screencapture -x /tmp/fallback.png; echo "fallback $?"');
  await pressConfirm(page, 'cancel');
  await shows(page, 'fallback 1');
  assert.equal(await page.evaluate(() => window.prompted), 1);
  assert.deepEqual(await page.evaluate(() => window.clickItems()), []);

  await answer(page, 'once');
  await run(page, 'sleep 12; screencapture -x /tmp/cancelled.png; echo "cancelled $?"');
  await page.until(() => window.clickItems().length === 1);
  await pressDeep(page, `${CLICK} [data-action="deny"]`);
  await shows(page, 'cancelled 1');
  assert.equal(await page.evaluate(() => window.displays.length), 0);
  assert.deepEqual(await page.evaluate(() => window.clickItems()), []);
  assert.deepEqual(page.errors, []);
});

test('a guest-tainted process reaches the agent with its tags', async (t) => {
  const page = await seven(t);
  await answer(page, { answer: 'deny', message: 'capture: the guest’s seat said no' });
  const result = await page.evaluate(async () => {
    const client = await globalThis.sliccRequestsClient();
    try {
      return await client.run(
        [
          'sh',
          '-c',
          `printf '%s\\n' '{"kind":"capture.screen","type":"image/png"}' | cat > /dev/embedder; echo "guest $?"`,
        ],
        { tag: 'slicc-taint:guest-seat-1' }
      );
    } finally {
      await client.close();
    }
  });
  assert.match(result.stdout, /guest 1/);
  assert.match(result.stderr, /capture: the guest’s seat said no/);
  const [seen] = await page.evaluate(() => window.faux.seen);
  assert.ok([seen.tag, ...seen.tags].includes('slicc-taint:guest-seat-1'), JSON.stringify(seen));
  assert.equal(await page.evaluate(() => window.displays.length), 0);
  assert.deepEqual(page.errors, []);
});

test('a hidden tab marks its title while a click waits, and another tab shows the click with here false and can only cancel it', async (t) => {
  const a = await seven(t);
  const b = await seven(t, await a.tab());
  await a.send('Page.bringToFront');
  await run(a, 'sleep 8; screencapture -x /tmp/elsewhere.png; echo "elsewhere $?"');
  await a.until(() => window.clickItems().length === 1);
  const title = await a.evaluate(() => document.title);
  await a.evaluate(() => {
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  assert.equal(await a.evaluate(() => document.title), `● ${title}`);
  await a.evaluate(() => {
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  assert.equal(await a.evaluate(() => document.title), title);
  await a.evaluate(() => {
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
    document.dispatchEvent(new Event('visibilitychange'));
  });

  await b.send('Page.bringToFront');
  await b.until(() => window.clickItems().length === 1);
  const [there] = await b.evaluate(() => window.clickItems());
  assert.equal(there.here, false);
  await b.until(
    (selector) => /Click in SLICC’s tab\./.test(window.deep(selector)?.textContent ?? ''),
    CLICK
  );
  assert.equal(
    await b.evaluate(
      (selector) => !!window.deep(selector)?.querySelector('[data-action="once"]'),
      CLICK
    ),
    false
  );
  await shoot(b, 'capture-click-elsewhere');
  await pressDeep(b, `${CLICK} [data-action="deny"]`);
  await shows(a, 'elsewhere 1');
  await a.until(() => window.clickItems().length === 0);
  assert.equal(await a.evaluate(() => document.title), title);
  assert.deepEqual(a.errors, []);
  assert.deepEqual(b.errors, []);
});

test('the indicator shows while a recording runs, Stop ends it so the program keeps a finished file, and the chip goes with the request', async (t) => {
  const page = await seven(t);
  await run(
    page,
    'screencapture -V 60 /tmp/stopped.webm; echo "screen $?"; test -s /tmp/stopped.webm && echo "screen file kept"'
  );
  await page.until(() => window.chips().length === 1);
  const [chip] = await page.evaluate(() => window.chips());
  assert.match(chip, /Recording screen · a terminal · \d+:\d\d/);
  await shoot(page, 'capture-live-chip');
  await page.evaluate(() => window.deep('[data-surface="live"] [data-action="live-act"]').click());
  await shows(page, 'screen 0', 60000);
  await shows(page, 'screen file kept');
  await page.until(() => window.chips().length === 0);

  await run(
    page,
    `exec 3<>/dev/embedder; printf '%s\\n' '{"kind":"audio.record","seconds":60}' >&3; cat <&3 > /tmp/mic.webm; echo "mic $?"; exec 3<&-`
  );
  await page.until(() => window.chips().some((chip) => chip.startsWith('Recording microphone')));
  await page.evaluate(() => window.deep('[data-surface="live"] [data-action="live-act"]').click());
  await shows(page, 'mic 0', 60000);
  await page.until(() => window.chips().length === 0);

  await run(
    page,
    `printf '%s\\n' '{"kind":"capture.screen","type":"image/png","delay":60}' | cat > /dev/embedder; echo "still $?"`
  );
  await page.until(() => window.chips().length === 1);
  assert.match((await page.evaluate(() => window.chips()))[0], /^Taking a photo · a terminal/);
  await page.evaluate(() => window.deep('[data-surface="live"] [data-action="live-act"]').click());
  await shows(page, 'stopped in seven');
  await shows(page, 'still 1');
  await page.until(() => window.chips().length === 0);

  await run(page, 'timeout 3 screencapture -V 60 /tmp/killed.webm; echo "killed $?"');
  await page.until(() => window.chips().length === 1);
  await shows(page, 'killed ', 60000);
  await page.until(() => window.chips().length === 0);
  assert.deepEqual(page.errors, []);
});

test('a terminal program that closes its microphone recording after reading its first bytes goes on, and the recording stops: its chip goes without ever ending, the recorder goes inactive and its fake tracks end', async (t) => {
  const page = await seven(t);
  await page.evaluate(() => {
    const { live } = document.querySelector('slicc-app').model;
    const items = {};
    const before = {
      asked: window.faux.seen.length,
      mics: window.mics.length,
      recorders: window.recorders.length,
    };
    window.early = { items, tracks: [] };
    live.on('items', (list) => {
      for (const { id, label, asker, endedAt } of list) {
        items[id] ??= { labels: [], asker, ended: false };
        if (!items[id].labels.includes(label)) items[id].labels.push(label);
        if (typeof endedAt === 'number') items[id].ended = true;
      }
    });
    window.earlyState = () => {
      const last = window.recorders.at(-1);
      const { dock } = document.querySelector('slicc-app');
      const id = dock.api.panels
        .map((panel) => panel.id)
        .findLast((id) => id.startsWith('terminal:'));
      const text = dock.content(id)?.screen.textContent ?? '';
      const od = /early od (\d+) fields (\d+) \[/.exec(text);
      return {
        items: live.items().map(({ label, asker, endedAt }) => ({
          label,
          asker,
          ended: typeof endedAt === 'number',
        })),
        chips: window.chips(),
        seen: Object.values(items),
        asked: window.faux.seen.length - before.asked,
        mics: window.mics.length - before.mics,
        recorders: window.recorders.length - before.recorders,
        recorder: last?.recorder.state ?? 'none',
        chunks: last?.chunks ?? 0,
        stream: (last?.recorder.stream?.getTracks() ?? []).map(
          (track) => `${track.kind} ${track.readyState}`
        ),
        saved: window.early.tracks.map((track) => `${track.kind} ${track.readyState}`),
        clicks: window.clickItems().length,
        terminal: {
          head: /early head (\d+)/.exec(text)?.[1] ?? null,
          od: od?.[1] ?? null,
          fields: od?.[2] ?? null,
          header: text.includes('fields 4 [1a 45 df a3]'),
          closed: /early closed (\d+)/.exec(text)?.[1] ?? null,
          input: /early closed \d+ after close/.test(text),
          notFound: text.includes('command not found'),
        },
      };
    };
  });
  const header = JSON.stringify({ kind: 'audio.record', gate: false });
  await run(
    page,
    `exec 3<>/dev/embedder; printf '%s\\n' '${header}' >&3; head -c 4 <&3 > /tmp/early.webm; r=$?; echo "early head $r"; h=$(od -An -tx1 -N4 /tmp/early.webm); o=$?; set -- $h; echo "early od $o fields $# [$*]"; read -r gate; exec 3<&-; echo "early closed $? after $gate"`
  );
  await printed(
    page,
    'early od 0 fields 4 [1a 45 df a3]',
    'head and od to report the first four bytes of the recording, its WebM header'
  );
  assert.deepEqual(
    await page.evaluate(() => {
      const { head, od, fields, header } = window.earlyState().terminal;
      return { head, od, fields, header };
    }),
    { head: '0', od: '0', fields: '4', header: true }
  );
  const held = await closing(
    page,
    'one live microphone item with its chip, a recording recorder and its live fake tracks, while the program holds the request open',
    () => {
      const items = document.querySelector('slicc-app').model.live.items();
      const recorder = window.recorders.at(-1)?.recorder;
      const tracks = recorder?.stream?.getTracks() ?? [];
      if (items.length !== 1 || window.chips().length !== 1) return null;
      if (recorder?.state !== 'recording' || tracks.length === 0) return null;
      if (!tracks.every((track) => track.readyState === 'live')) return null;
      window.early.tracks = tracks;
      const [{ kind, label, what, asker, endedAt, action }] = items;
      return {
        item: { kind, label, what, asker, ended: endedAt !== undefined, action: action?.label },
        chip: window.chips()[0],
        tracks: tracks.map((track) => track.kind),
      };
    }
  );
  assert.deepEqual(held.item, {
    kind: 'microphone',
    label: 'Recording microphone',
    what: '',
    asker: 'a terminal',
    ended: false,
    action: 'Stop',
  });
  assert.match(held.chip, /^Recording microphone · a terminal · \d+:\d\d/);
  assert.deepEqual(held.tracks, ['audio']);

  await run(page, 'close');
  await printed(
    page,
    'early closed 0 after close',
    'the program to read the typed line, close the request and go on'
  );
  await closing(
    page,
    'the microphone item and its chip to go',
    () =>
      document.querySelector('slicc-app').model.live.items().length === 0 &&
      window.chips().length === 0
  );
  await closing(
    page,
    'the recorder to go inactive',
    () => window.recorders.at(-1)?.recorder.state === 'inactive'
  );
  await closing(
    page,
    'every fake track the recorder had to end',
    () =>
      window.early.tracks.length > 0 &&
      window.early.tracks.every((track) => track.readyState === 'ended')
  );
  const after = await page.evaluate(() => window.earlyState());
  assert.deepEqual(after.seen, [
    { labels: ['Recording microphone'], asker: 'a terminal', ended: false },
  ]);
  assert.deepEqual(
    { asked: after.asked, mics: after.mics, recorders: after.recorders, clicks: after.clicks },
    { asked: 1, mics: 1, recorders: 1, clicks: 0 }
  );
  assert.deepEqual(
    await page.evaluate(() => {
      const { kind, options } = window.faux.seen.at(-1);
      return { kind, options };
    }),
    { kind: 'audio.record', options: { gate: false } }
  );
  assert.equal(await page.evaluate(() => window.prompted), 0);
  assert.deepEqual(page.errors, []);
});

test('each switch refuses its kind before the agent is asked, ends a live capture when turned off, survives a reload, and no program can reach it', async (t) => {
  const page = await seven(t);
  assert.deepEqual(
    await page.evaluate(() => document.querySelector('slicc-app').model.switches.list()),
    [
      { key: 'camera', label: 'Camera', on: true },
      { key: 'microphone', label: 'Microphone', on: true },
      { key: 'screen', label: 'Screen', on: true },
      { key: 'remote-browser', label: 'Browser control from linked devices', on: true },
      { key: 'serial', label: 'Serial ports', on: true },
      { key: 'usb', label: 'USB devices', on: true },
      { key: 'hid', label: 'HID devices', on: true },
      { key: 'ble', label: 'Bluetooth devices', on: true },
      { key: 'midi', label: 'MIDI devices', on: true },
      { key: 'previews', label: 'Public previews', on: true },
    ]
  );
  await run(page, 'screencapture -V 60 /tmp/cut.webm; echo "cut $?"');
  await page.until(() => window.chips().length === 1 && window.displays.length === 1);
  await recording(page);
  await page.evaluate(() =>
    document.querySelector('slicc-app').model.switches.set('screen', false)
  );
  await shows(page, 'cut 0', 60000);
  await page.until(() => window.chips().length === 0);

  await page.evaluate(() =>
    document.querySelector('slicc-app').model.switches.set('microphone', false)
  );
  const before = await page.evaluate(() => window.faux.seen.length);
  await run(
    page,
    `printf '%s\\n' '{"kind":"capture.screen","type":"image/png"}' | cat > /dev/embedder; echo "screen off $?"`
  );
  await shows(page, "screen capture is off in seven's settings");
  await shows(page, 'screen off 1');
  await run(
    page,
    `printf '%s\\n' '{"kind":"audio.record","seconds":1}' | cat > /dev/embedder; echo "mic off $?"`
  );
  await shows(page, "microphone capture is off in seven's settings");
  await shows(page, 'mic off 1');
  assert.equal(await page.evaluate(() => window.faux.seen.length), before);
  assert.equal(await page.evaluate(() => window.displays.length), 1);

  await run(
    page,
    'grep -rlsF slicc-os.switches /etc /home /root /tmp /var 2>/dev/null; echo "kernel files checked"'
  );
  await shows(page, 'kernel files checked');
  const screen = await page.evaluate(() => {
    const { dock } = document.querySelector('slicc-app');
    const id = dock.api.panels
      .map((panel) => panel.id)
      .findLast((id) => id.startsWith('terminal:'));
    return dock.content(id).screen.textContent;
  });
  assert.doesNotMatch(screen.replace(/grep -rlsF slicc-os\.switches/, ''), /slicc-os\.switches/);

  await page.reload();
  await ready(page);
  assert.deepEqual(
    await page.evaluate(() =>
      document
        .querySelector('slicc-app')
        .model.switches.list()
        .map(({ key, on }) => [key, on])
    ),
    [
      ['camera', true],
      ['microphone', false],
      ['screen', false],
      ['remote-browser', true],
      ['serial', true],
      ['usb', true],
      ['hid', true],
      ['ble', true],
      ['midi', true],
      ['previews', true],
    ]
  );
  await page.evaluate(() => document.querySelector('slicc-app').show('settings'));
  await page.until(() => !!window.deep('[data-surface="switches"] [data-id="screen"]'));
  assert.equal(
    await page.evaluate(() => window.deep('[data-surface="switches"] [data-id="screen"]').checked),
    false
  );
  assert.deepEqual(
    await page.evaluate(() =>
      [...window.deep('[data-surface="switches"]').querySelectorAll('[data-id]')].map((item) => [
        item.dataset.id,
        item.textContent.trim(),
        item.checked,
      ])
    ),
    [
      ['camera', 'Camera', true],
      ['microphone', 'Microphone', false],
      ['screen', 'Screen', false],
      ['remote-browser', 'Browser control from linked devices', true],
      ['serial', 'Serial ports', true],
      ['usb', 'USB devices', true],
      ['hid', 'HID devices', true],
      ['ble', 'Bluetooth devices', true],
      ['midi', 'MIDI devices', true],
      ['previews', 'Public previews', true],
    ]
  );
  await shoot(page, 'capture-switches', { show: 'settings', target: '[data-section="switches"]' });
  await run(page, 'screencapture -x /tmp/still-off.png; echo "still off $?"');
  await shows(page, 'still off 1');
  assert.deepEqual(page.errors, []);
});

test('when the page can’t save the Screen switch, turning it off mid-recording still ends the take, its chip goes at once without ending, and the next capture.screen in the page is refused before the agent or the picker', async (t) => {
  const page = await seven(t);
  await page.evaluate(() => {
    window.sawEnded = false;
    document.querySelector('slicc-app').model.live.on('items', (list) => {
      if (list.some((item) => item.endedAt !== undefined)) window.sawEnded = true;
    });
  });
  const saved = await page.evaluate(() => localStorage.getItem('slicc-os.switches'));
  await run(page, 'screencapture -V 60 /tmp/unsaved.webm; echo "unsaved $?"');
  await page.until(() => window.chips().length === 1 && window.displays.length === 1);
  await recording(page);
  const cut = await page.evaluate(() => {
    const { model } = document.querySelector('slicc-app');
    const setItem = Storage.prototype.setItem;
    const refused = [];
    Storage.prototype.setItem = function (key, value) {
      if (this === localStorage && key === 'slicc-os.switches') {
        refused.push(JSON.parse(value));
        throw new DOMException('The quota has been exceeded.', 'QuotaExceededError');
      }
      return setItem.call(this, key, value);
    };
    try {
      model.switches.set('screen', false);
    } finally {
      Storage.prototype.setItem = setItem;
    }
    return {
      refused,
      saved: localStorage.getItem('slicc-os.switches'),
      screen: model.switches.list().find(({ key }) => key === 'screen')?.on,
      items: model.live.items().length,
    };
  });
  assert.deepEqual(cut, { refused: [{ screen: false }], saved, screen: false, items: 0 });
  await shows(page, 'unsaved 0', 60000);
  assert.deepEqual(
    await page.evaluate(() => ({
      recorder: window.take().recorder,
      track: window.displayTrack.readyState,
    })),
    { recorder: 'inactive', track: 'ended' }
  );
  await page.until(() => window.chips().length === 0);
  assert.equal(await page.evaluate(() => window.sawEnded), false);

  const off = "screen capture is off in seven's settings";
  assert.equal((await screen(page)).includes(off), false);
  const opened = () => ({
    asked: window.faux.seen.length,
    displays: window.displays.length,
    mics: window.mics.length,
    recorders: window.recorders.length,
  });
  const before = await page.evaluate(opened);
  assert.deepEqual(before, { asked: 1, displays: 1, mics: 0, recorders: 1 });
  await run(
    page,
    `printf '%s\\n' '{"kind":"capture.screen","type":"image/png"}' | cat > /dev/embedder; echo "after $?"`
  );
  await shows(page, off);
  await shows(page, 'after 1');
  assert.deepEqual(await page.evaluate(opened), before);
  assert.deepEqual(await page.evaluate(() => window.clickItems()), []);
  assert.deepEqual(await page.evaluate(() => window.chips()), []);
  assert.equal(await page.evaluate(() => window.prompted), 0);
  assert.deepEqual(page.errors, []);
});

test('the Microphone switch also covers a transcribe that listens: it shows a chip, turning the switch off ends it, and then it is refused while probes still answer', async (t) => {
  const page = await seven(t);
  const listen = (name) =>
    `exec 3<>/dev/embedder; printf '%s\\n' '{"kind":"audio.transcribe","engine":"webspeech","seconds":60}' >&3; cat <&3; echo "${name} $?"; exec 3<&-`;
  await run(page, listen('listening'));
  await page.until(() => window.chips().some((chip) => chip.startsWith('Recording microphone')));
  await page.until(() => window.recognitions === 1);
  assert.deepEqual(await page.evaluate(() => window.faux.seen), []);
  await page.evaluate(() =>
    document.querySelector('slicc-app').model.switches.set('microphone', false)
  );
  await shows(page, 'listening 0', 60000);
  await page.until(() => window.chips().length === 0);

  await run(page, listen('refused'));
  await shows(page, "microphone capture is off in seven's settings");
  await shows(page, 'refused 1');
  assert.equal(await page.evaluate(() => window.recognitions), 1);
  await run(
    page,
    `exec 3<>/dev/embedder; printf '%s\\n' '{"kind":"audio.transcribe","status":true}' >&3; cat <&3; echo "probe $?"; exec 3<&-`
  );
  await shows(page, 'platform: ready (Web Speech)');
  await shows(page, 'probe 0');
  assert.equal(await page.evaluate(() => window.prompted), 0);
  assert.deepEqual(page.errors, []);
});

test('turning Screen off while a click item waits withdraws it at once and refuses the request with no click, and its old answer opens nothing, before or after Screen is back on', async (t) => {
  const page = await seven(t);
  const ask = (echo) =>
    run(
      page,
      `sleep 8; printf '%s\\n' '{"kind":"capture.screen","type":"image/png"}' | cat > /dev/embedder; echo "${echo} $?"`
    );
  const decide = (id) =>
    page.evaluate(
      (id) => document.querySelector('slicc-app').model.approvals.decide(id, 'once'),
      id
    );
  await ask('waited');
  await page.until(() => window.clickItems().length === 1);
  await page.until((selector) => !!window.deep(selector), CLICK);
  const [{ id }] = await page.evaluate(() => window.clickItems());
  await page.evaluate(() =>
    document.querySelector('slicc-app').model.switches.set('screen', false)
  );
  await shows(page, "screen capture is off in seven's settings");
  await shows(page, 'waited 1');
  await page.until(() => window.clickItems().length === 0);
  await page.until((selector) => !window.deep(selector), CLICK);
  await decide(id);
  await page.evaluate(() => document.querySelector('slicc-app').model.switches.set('screen', true));
  await decide(id);
  assert.deepEqual(await page.evaluate(() => window.clickItems()), []);
  assert.equal(await page.evaluate(() => window.displays.length), 0);

  await ask('again');
  await page.until(() => window.clickItems().length === 1);
  const [next] = await page.evaluate(() => window.clickItems());
  assert.notEqual(next.id, id);
  await decide(id);
  assert.deepEqual(
    (await page.evaluate(() => window.clickItems())).map((item) => item.id),
    [next.id]
  );
  assert.equal(await page.evaluate(() => window.displays.length), 0);
  await pressDeep(page, `${CLICK} [data-action="deny"]`);
  await shows(page, 'again 1');
  assert.equal(await page.evaluate(() => window.displays.length), 0);
  assert.equal(await page.evaluate(() => window.prompted), 0);
  assert.deepEqual(page.errors, []);
});

test('turning Screen off while the agent decides refuses the request at once with the switch-off text, aborts the signal seven handed the agent with it, and the agent’s late once opens nothing', async (t) => {
  const page = await seven(t);
  await answer(page, 'hold');
  await run(
    page,
    `printf '%s\\n' '{"kind":"capture.screen","type":"image/png"}' | cat > /dev/embedder; echo "retired $?"`
  );
  await page.until(() => window.faux.held.length === 1);
  assert.deepEqual(await page.evaluate(() => window.faux.aborted), []);
  await page.evaluate(() =>
    document.querySelector('slicc-app').model.switches.set('screen', false)
  );
  await shows(page, "screen capture is off in seven's settings");
  await shows(page, 'retired 1');
  assert.deepEqual(await page.evaluate(() => window.faux.aborted), [
    "screen capture is off in seven's settings",
  ]);
  await page.evaluate(() => {
    for (const resolve of window.faux.held) resolve('once');
  });
  await page.evaluate(() => document.querySelector('slicc-app').model.switches.set('screen', true));
  await answer(page, { answer: 'deny', message: 'capture: after the retired wait' });
  await run(
    page,
    `printf '%s\\n' '{"kind":"capture.screen","type":"image/png"}' | cat > /dev/embedder; echo "next $?"`
  );
  await shows(page, 'capture: after the retired wait');
  await shows(page, 'next 1');
  assert.equal(await page.evaluate(() => window.faux.seen.length), 2);
  assert.equal(await page.evaluate(() => window.displays.length), 0);
  assert.deepEqual(await page.evaluate(() => window.clickItems()), []);
  assert.deepEqual(await page.evaluate(() => window.chips()), []);
  assert.equal(await page.evaluate(() => window.prompted), 0);
  assert.deepEqual(page.errors, []);
});

test('a click nobody answers times out after 5 minutes with nobody clicked within 5 min', async (t) => {
  const page = await seven(t);
  await run(
    page,
    `sleep 8; printf '%s\\n' '{"kind":"capture.screen","type":"image/png"}' | cat > /dev/embedder; echo "late $?"`
  );
  await page.until(() => window.clickItems().length === 1);
  await shows(page, 'nobody clicked within 5 min', 330000);
  await shows(page, 'late 1');
  await page.until(() => window.clickItems().length === 0);
  assert.equal(await page.evaluate(() => window.displays.length), 0);
  assert.deepEqual(page.errors, []);
});

const DECIDING = 'waiting for the agent to answer the request to capture';
const UNANSWERED = "the agent couldn't answer the request to capture";
const ANSWER_MS = 360000;
const count = (text, part) => text.split(part).length - 1;

test('an agent that never answers is refused after 6 min with the agent couldn’t answer, after one waiting line, and its late answer opens nothing', async (t) => {
  const page = await seven(t);
  await answer(page, 'hold');
  const started = Date.now();
  await run(
    page,
    `printf '%s\\n' '{"kind":"capture.screen","type":"image/png"}' | cat > /dev/embedder; echo "unanswered $?"`
  );
  await shows(page, DECIDING);
  assert.equal(await page.evaluate(() => window.faux.held.length), 1);
  await shows(page, UNANSWERED, ANSWER_MS + 60000);
  await shows(page, 'unanswered 1');
  const took = Date.now() - started;
  assert.ok(took >= ANSWER_MS - 5000 && took < ANSWER_MS + 60000, `refused after ${took} ms`);
  assert.equal(count(await screen(page), DECIDING), 1);
  assert.deepEqual(await page.evaluate(() => window.faux.aborted), [UNANSWERED]);
  assert.equal(await page.evaluate(() => window.prompted), 0);

  await page.evaluate(() => {
    for (const resolve of window.faux.held) resolve('once');
  });
  await answer(page, { answer: 'deny', message: 'capture: after the late answer' });
  await run(
    page,
    `printf '%s\\n' '{"kind":"capture.screen","type":"image/png"}' | cat > /dev/embedder; echo "next $?"`
  );
  await shows(page, 'capture: after the late answer');
  await shows(page, 'next 1');
  assert.equal(await page.evaluate(() => window.displays.length), 0);
  assert.deepEqual(await page.evaluate(() => window.clickItems()), []);
  assert.deepEqual(await page.evaluate(() => window.chips()), []);
  assert.equal(await page.evaluate(() => window.prompted), 0);
  assert.equal(count(await screen(page), DECIDING), 1);
  assert.deepEqual(page.errors, []);
});

test('an agent that answers once after 3 s shows one waiting line and then the click item as before', async (t) => {
  const page = await seven(t);
  await answer(page, 'slow');
  await run(page, 'sleep 8; screencapture -x /tmp/slow.png; echo "slow $?"');
  await shows(page, DECIDING);
  await page.until(() => window.clickItems().length === 1);
  await shows(page, "waiting for a click in seven's tab: choose what to share");
  await pressDeep(page, `${CLICK} [data-action="once"]`);
  await shows(page, 'slow 0');
  assert.equal(count(await screen(page), DECIDING), 1);
  assert.deepEqual(await page.evaluate(() => window.displays), [{ active: true }]);
  assert.deepEqual(await page.evaluate(() => window.clickItems()), []);
  assert.equal(await page.evaluate(() => window.prompted), 0);
  assert.deepEqual(page.errors, []);
});

test('a screen recording with the microphone that the guard stops mid-take, when the shared tab turns into seven, loses its chip at once instead of ending it', async (t) => {
  const page = await seven(t);
  await page.evaluate(() => {
    window.sawEnded = false;
    document.querySelector('slicc-app').model.live.on('items', (list) => {
      if (list.some((item) => item.endedAt !== undefined)) window.sawEnded = true;
    });
  });
  await run(page, 'screencapture -V 60 -g /tmp/flip.webm; echo "fl""ip over"');
  await page.until(() => window.chips().length === 1 && window.mics.length === 1);
  await recording(page);
  const cut = await page.evaluate(() => {
    window.handle = { handle: 'slicc-seven', origin: location.origin };
    window.displayTrack.dispatchEvent(new Event('capturehandlechange'));
    return {
      items: document.querySelector('slicc-app').model.live.items().length,
      track: window.displayTrack.readyState,
    };
  });
  assert.deepEqual(cut, { items: 0, track: 'ended' });
  await shows(page, 'flip over', 60000);
  await page.until(() => window.chips().length === 0);
  assert.equal(await page.evaluate(() => window.sawEnded), false);
  assert.deepEqual(page.errors, []);
});
