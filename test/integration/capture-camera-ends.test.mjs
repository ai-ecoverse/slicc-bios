import assert from 'node:assert/strict';
import { test } from 'node:test';
import { run, shows } from './bios.mjs';
import { ask, plain, recorded, STOP, seven, states } from './capture-camera-fixture.mjs';

const answer = (page, value) =>
  page.evaluate((value) => {
    window.faux.answer = value;
  }, value);

const micShaped = (kind, header, name) =>
  `printf '%s\\n' '${JSON.stringify({ kind, ...header })}' | cat > /dev/embedder 2> /tmp/${name}.err; echo "${name} $?"; grep -q 'answer this microphone request' /tmp/${name}.err && echo "${name} refused"`;

const shaped = (header, name) =>
  `printf '%s\\n' '${JSON.stringify({ kind: 'capture.camera', ...header })}' | cat > /dev/embedder 2> /tmp/${name}.err; echo "${name} $?"; grep -q 'answer this camera request' /tmp/${name}.err && echo "${name} refused"`;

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

test('a deny with a message, a blocked camera, EAGAIN’s own prompt, and camera requests of another shape are all refused without opening the camera', async (t) => {
  const page = await seven(t);
  await answer(page, { answer: 'deny', message: 'capture: denied by the approval judge: not now' });
  await run(page, plain({ type: 'image/png' }, 'denied'));
  await shows(page, 'capture: denied by the approval judge: not now');
  await shows(page, 'denied 1');

  await answer(page, 'once');
  await states(page, { camera: 'denied' });
  await run(page, plain({ type: 'image/png' }, 'blocked'));
  await shows(page, 'camera permission is blocked for this site');
  await shows(page, 'blocked 1');
  await states(page, { camera: 'granted' });

  await answer(page, 'EAGAIN');
  await run(page, `sleep 8; ${plain({ type: 'image/png' }, 'fallback')}`);
  await page.until(() => {
    const walk = (root) => {
      for (const element of root.querySelectorAll('*')) {
        if (element.localName === 'slicc-confirm') return element;
        const inner = element.shadowRoot && walk(element.shadowRoot);
        if (inner) return inner;
      }
      return null;
    };
    return /take a photo with your camera/.test(walk(document)?.shadowRoot?.textContent ?? '');
  });
  await pressConfirm(page, 'cancel');
  await shows(page, 'the request to use the camera was dismissed');
  await shows(page, 'fallback 1');
  assert.equal(await page.evaluate(() => window.prompted), 1);

  await answer(page, 'once');
  const seen = await page.evaluate(() => window.faux.seen.length);
  await run(page, shaped({ type: 'image/png', device: 'cam 1' }, 'device'));
  await shows(page, 'device 1');
  await shows(page, 'device refused');
  await run(page, shaped({ type: 'image/png', device: 'a'.repeat(257) }, 'longdevice'));
  await shows(page, 'longdevice 1');
  await shows(page, 'longdevice refused');
  for (const kind of ['capture.camera', 'capture.screen']) {
    const name = `longmic${kind.slice(8)}`;
    await run(
      page,
      micShaped(kind, { type: 'video/webm', duration: 1, microphone: 'm'.repeat(257) }, name)
    );
    await shows(page, `${name} 1`);
    await shows(page, `${name} refused`);
  }
  assert.equal(await page.evaluate(() => window.faux.seen.length), seen);
  for (const [name, header] of [
    ['facing', { type: 'image/png', asks: { video: { facingMode: 'user' } } }],
    ['sound', { type: 'image/png', asks: { video: true, audio: true } }],
    [
      'other',
      { type: 'image/png', device: 'cam-1', asks: { video: { deviceId: { exact: 'cam-2' } } } },
    ],
    ['loose', { type: 'image/png', device: 'cam-1', asks: { video: { deviceId: 'cam-1' } } }],
    ['screen', { type: 'image/png', asks: { video: { displaySurface: 'monitor' } } }],
    ['extra', { type: 'image/png', asks: { video: true, peerIdentity: 'x' } }],
    ...[null, 0, ''].flatMap((audio, index) => [
      [`stillaudio${index}`, { type: 'image/png', asks: { video: true, audio } }],
      [`videoaudio${index}`, { type: 'video/webm', duration: 1, asks: { video: true, audio } }],
      [
        `bothaudio${index}`,
        { type: 'video/webm', duration: 1, microphone: true, asks: { video: true, audio } },
      ],
    ]),
    ['bothfalse', { type: 'video/webm', duration: 1, microphone: true, asks: { video: true } }],
    ...[null, 0, ''].flatMap((video, index) => [
      [`stillvideo${index}`, { type: 'image/png', asks: { video } }],
      [`videovideo${index}`, { type: 'video/webm', duration: 1, asks: { video } }],
    ]),
    ['nullwidth', { type: 'image/png', asks: { video: { width: null } } }],
    ...['date', 'map', 'bytes'].map((built) => [`built${built}`, { type: 'image/png', built }]),
  ]) {
    await run(page, shaped(header, name));
    await shows(page, `${name} 1`);
    await shows(page, `${name} refused`);
  }
  assert.deepEqual(await page.evaluate(() => window.opened), []);
  assert.deepEqual(page.errors, []);
});

test('seven stops the camera it handed out when the request ends, even when the module keeps its tracks', async (t) => {
  const page = await seven(t);
  const longest = 'a'.repeat(256);
  await run(
    page,
    ask({ type: 'image/png', warmup: 0, device: longest }, '/tmp/longest.png', 'longest')
  );
  await shows(page, 'longest 0');
  assert.deepEqual((await page.evaluate(() => window.opened))[0].constraints.video, {
    deviceId: { exact: longest },
  });
  await page.evaluate(() => {
    window.opened = [];
  });
  await run(page, ask({ type: 'image/png', warmup: 0, keep: true }, '/tmp/kept.png', 'kept'));
  await shows(page, 'kept 0');
  await page.until(() => window.opened.length === 1 && window.running === 0);
  await run(
    page,
    ask(
      { type: 'video/webm', duration: 1, microphone: true, keep: true },
      '/tmp/kept.webm',
      'kept video'
    )
  );
  await shows(page, 'kept video 0', 60000);
  await page.until(() => window.opened.length === 2 && window.running === 0);
  await run(
    page,
    ask({ type: 'video/webm', duration: 60, keep: true }, '/tmp/stopped.webm', 'kept stop')
  );
  await page.until(() => window.chips().length === 1 && window.running === 1);
  await recorded(page);
  await page.evaluate((selector) => window.deep(selector).click(), STOP);
  await shows(page, 'kept stop 0', 60000);
  await page.until(() => window.chips().length === 0 && window.running === 0);
  assert.deepEqual(page.errors, []);
});

test('a duration-limited camera recording ends its chip when the recording stops, before the program reads the reply, and the ended chip goes 3 s later', async (t) => {
  const page = await seven(t);
  const header = { kind: 'capture.camera', type: 'video/webm', microphone: true, duration: 1 };
  await run(
    page,
    `exec 3<>/dev/embedder; printf '%s\\n' '${JSON.stringify(header)}' >&3; sleep 12; cat <&3 > /tmp/late.webm; echo "late $?"; exec 3<&-; test -s /tmp/late.webm && echo "late kept"`
  );
  await page.evaluate(() => {
    window.screenText = () => {
      const { dock } = document.querySelector('slicc-app');
      const id = dock.api.panels
        .map((panel) => panel.id)
        .findLast((id) => id.startsWith('terminal:'));
      return dock.content(id).screen.textContent;
    };
  });
  await page.until(() => window.chips().some((chip) => chip.startsWith('Recording camera')));
  const seen = await page.until(() => {
    const chip = window.deep('[data-surface="live"] [data-id]');
    if (!chip?.hasAttribute('data-ended')) return null;
    return {
      text: chip.textContent.replace(/\s+/g, ' ').trim(),
      action: chip.querySelector('[data-action="live-act"]')?.textContent.trim(),
      read: window.screenText().includes('late 0'),
      running: window.running,
    };
  });
  assert.match(seen.text, /^Recorded camera · with microphone · a terminal · Ended/);
  assert.equal(seen.action, 'Dismiss');
  assert.equal(seen.read, false);
  assert.equal(seen.running, 0);
  await page.until(() => window.chips().length === 0);
  assert.equal(await page.evaluate(() => window.screenText().includes('late 0')), false);
  await shows(page, 'late 0', 60000);
  await shows(page, 'late kept');
  assert.deepEqual(page.errors, []);
});
