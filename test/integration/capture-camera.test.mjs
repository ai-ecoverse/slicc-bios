import assert from 'node:assert/strict';
import { test } from 'node:test';
import { run, shows } from './bios.mjs';
import { ask, plain, recorded, STOP, seven, states } from './capture-camera-fixture.mjs';
import { shoot } from './shots.mjs';

const turn = (page, key, on) =>
  page.evaluate(
    ([key, on]) => document.querySelector('slicc-app').model.switches.set(key, on),
    [key, on]
  );

async function pressDeep(page, selector) {
  await page.until((selector) => {
    const button = window.deep(selector);
    const box = button?.getBoundingClientRect();
    if (!box || box.width <= 0) return false;
    let owner = button;
    while (owner && typeof owner.arming !== 'number')
      owner = owner.parentElement ?? owner.getRootNode()?.host;
    const key = [
      selector,
      button.disabled,
      button.textContent,
      box.x,
      box.y,
      box.width,
      box.height,
    ].join();
    const now = performance.now();
    if (window.settled?.key !== key) window.settled = { key, since: now };
    return now - window.settled.since >= (owner?.arming ?? 500) + 100;
  }, selector);
  const { x, y } = await page.evaluate((selector) => {
    const box = window.deep(selector).getBoundingClientRect();
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  }, selector);
  for (const type of ['mousePressed', 'mouseReleased'])
    await page.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 });
}

const CLICK = 'dialog[data-kind="click"]';

test('a typed camera still opens the named camera at once, a background one asks Allow camera only while the browser would prompt, and its click opens the camera', async (t) => {
  const page = await seven(t);
  await states(page, { camera: 'prompt' });
  await run(
    page,
    `${ask({ type: 'image/png', device: 'cam-1', warmup: 0 }, '/tmp/typed.png', 'typed')}; head -c 4 /tmp/typed.png | tail -c 3; echo`
  );
  await shows(page, 'typed 0');
  await shows(page, 'PNG');
  assert.deepEqual(await page.evaluate(() => window.clickItems()), []);
  const [seen] = await page.evaluate(() => window.faux.seen);
  assert.equal(seen.kind, 'capture.camera');
  assert.equal(seen.label, 'Fake Camera');
  const [typed] = await page.evaluate(() => window.opened);
  assert.deepEqual(typed.constraints.video, { deviceId: { exact: 'cam-1' } });
  assert.equal(typed.constraints.audio ?? false, false);

  await run(page, `sleep 8; ${ask({ type: 'image/jpeg', warmup: 0 }, '/tmp/asked.jpg', 'asked')}`);
  await page.until(() => window.clickItems().length === 1);
  const [item] = await page.evaluate(() => window.clickItems());
  assert.equal(item.subject, 'capture');
  assert.equal(item.what, 'camera');
  assert.equal(item.action, 'Allow camera');
  assert.equal(item.title, 'Allow the camera?');
  assert.match(
    item.body,
    /^A program asks SLICC to take a photo with your camera\. The browser asks next whether SLICC may use it\.$/
  );
  await shows(page, "waiting for a click in SLICC's tab: allow the camera");
  assert.equal(await page.evaluate(() => window.opened.length), 1);
  await shoot(page, 'camera-click-item');
  await pressDeep(page, `${CLICK} [data-action="once"]`);
  await shows(page, 'asked 0');
  assert.equal(await page.evaluate(() => window.opened.at(-1).active), true);

  await states(page, { camera: 'granted' });
  await run(
    page,
    `sleep 8; ${ask({ type: 'image/png', warmup: 0 }, '/tmp/granted.png', 'granted')}`
  );
  await shows(page, 'granted 0');
  assert.deepEqual(await page.evaluate(() => window.clickItems()), []);
  assert.equal(await page.evaluate(() => window.opened.length), 3);
  await page.until(() => window.running === 0);
  assert.equal(await page.evaluate(() => window.prompted), 0);
  assert.deepEqual(page.errors, []);
});

test('a camera recording with the microphone asks one click for both, opens them in one call, shows its chip, and Stop leaves a finished file', async (t) => {
  const page = await seven(t);
  await states(page, { microphone: 'prompt' });
  await run(
    page,
    `sleep 8; ${ask({ type: 'video/webm', microphone: true, duration: 60 }, '/tmp/both.webm', 'both')}; test -s /tmp/both.webm && echo "both file kept"`
  );
  await page.until(() => window.clickItems().length === 1);
  const [item] = await page.evaluate(() => window.clickItems());
  assert.equal(item.action, 'Allow camera and microphone');
  assert.equal(item.title, 'Allow the camera and microphone?');
  assert.match(
    item.body,
    /record from your camera and microphone for up to 60 seconds\. The browser asks next whether SLICC may use them\.$/
  );
  await shows(page, "waiting for a click in SLICC's tab: allow the camera and microphone");
  await shoot(page, 'camera-click-both');
  await pressDeep(page, `${CLICK} [data-action="once"]`);
  await page.until(() => window.chips().length === 1);
  assert.match(
    (await page.evaluate(() => window.chips()))[0],
    /^Recording camera · with microphone · a terminal · \d+:\d\d/
  );
  const opened = await page.evaluate(() => window.opened);
  assert.equal(opened.length, 1);
  assert.deepEqual(opened[0].constraints, { video: true, audio: true });
  assert.equal(opened[0].active, true);
  await recorded(page);
  await shoot(page, 'camera-live-chip');
  await page.evaluate((selector) => window.deep(selector).click(), STOP);
  await shows(page, 'both 0', 60000);
  await shows(page, 'both file kept');
  await page.until(() => window.chips().length === 0);
  await page.until(() => window.running === 0);

  await run(page, ask({ type: 'image/png', warmup: 60 }, '/tmp/still.png', 'still'));
  await page.until(() => window.chips().length === 1);
  assert.match((await page.evaluate(() => window.chips()))[0], /^Taking a photo · a terminal/);
  await page.evaluate((selector) => window.deep(selector).click(), STOP);
  await shows(page, 'stopped in SLICC');
  await shows(page, 'still 1');
  await page.until(() => window.chips().length === 0);
  await page.until(() => window.running === 0);
  assert.deepEqual(page.errors, []);
});

test('the Camera and Microphone switches refuse before the agent and end a live camera recording, while listing devices still answers with no chip', async (t) => {
  const page = await seven(t);
  await page.evaluate(() => {
    window.items = 0;
    document.querySelector('slicc-app').model.live.on('items', (list) => {
      window.items = Math.max(window.items, list.length);
    });
  });
  await turn(page, 'camera', false);
  await turn(page, 'microphone', false);
  await run(
    page,
    `exec 3<>/dev/embedder; printf '%s\\n' '{"kind":"capture.devices"}' >&3; cat <&3; echo "listed $?"; exec 3<&-`
  );
  await shows(page, 'listed 0');
  const listed = await page.evaluate(() => {
    const { dock } = document.querySelector('slicc-app');
    const id = dock.api.panels
      .map((panel) => panel.id)
      .findLast((id) => id.startsWith('terminal:'));
    return dock.content(id).screen.textContent;
  });
  assert.match(listed, /video\s+cam-1\s+Fake Camera/);
  assert.match(listed, /audio\s+mic-1\s+Fake Microphone/);
  await run(
    page,
    `exec 3<>/dev/embedder; printf '%s\\n' '{"kind":"audio.record","devices":true}' >&3; cat <&3; echo "mics $?"; exec 3<&-`
  );
  await shows(page, 'mics 0');
  assert.deepEqual(await page.evaluate(() => window.faux.seen), []);
  assert.equal(await page.evaluate(() => window.prompted), 0);
  assert.equal(await page.evaluate(() => window.items), 0);

  await run(page, plain({ type: 'image/png' }, 'camera off'));
  await shows(page, "camera capture is off in SLICC's settings");
  await shows(page, 'camera off 1');
  await turn(page, 'camera', true);
  await run(page, plain({ type: 'video/webm', microphone: true, duration: 1 }, 'half off'));
  await shows(page, "microphone capture is off in SLICC's settings");
  await shows(page, 'half off 1');
  assert.deepEqual(await page.evaluate(() => window.faux.seen), []);
  assert.deepEqual(await page.evaluate(() => window.opened), []);

  await turn(page, 'microphone', true);
  await run(
    page,
    ask({ type: 'video/webm', microphone: true, duration: 60 }, '/tmp/cut.webm', 'cut')
  );
  await page.until(() => window.chips().length === 1 && window.running === 2);
  await recorded(page);
  await turn(page, 'microphone', false);
  await shows(page, 'cut 0', 60000);
  await page.until(() => window.chips().length === 0 && window.running === 0);

  await run(page, ask({ type: 'video/webm', duration: 60 }, '/tmp/cut2.webm', 'cut2'));
  await page.until(() => window.chips().length === 1 && window.running === 1);
  await recorded(page);
  await turn(page, 'camera', false);
  await shows(page, 'cut2 0', 60000);
  await page.until(() => window.chips().length === 0 && window.running === 0);
  await turn(page, 'camera', true);
  await turn(page, 'microphone', true);
  assert.deepEqual(page.errors, []);
});
