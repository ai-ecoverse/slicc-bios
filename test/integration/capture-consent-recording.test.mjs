import assert from 'node:assert/strict';
import { test } from 'node:test';
import { run, shows } from './bios.mjs';
import { CLICK, pressDeep, recording, seven } from './capture-consent-fixture.mjs';
import { shoot } from './shots.mjs';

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
  await shows(page, 'stopped in SLICC');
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
