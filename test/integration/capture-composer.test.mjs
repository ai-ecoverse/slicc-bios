import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  chat,
  clicked,
  failure,
  OFF,
  openMenu,
  outcome,
  press,
  recording,
  settled,
  seven,
  takes,
  UNCLICKED,
} from './capture-composer-fixture.mjs';

test('the composer’s Record audio records inside the click with no consent and no click item, and the chip’s Stop attaches the recording', async (t) => {
  const page = await seven(t);
  await chat(page);
  await openMenu(page);
  await press(page, 'record-audio');
  await page.until(() => window.chips().some((chip) => chip.startsWith('Recording microphone')));
  assert.match(
    (await page.evaluate(() => window.chips()))[0],
    /^Recording microphone · you · \d+:\d\d/
  );
  const [mic] = await page.evaluate(() =>
    window.mics.map(({ constraints, active }) => ({ constraints, active }))
  );
  assert.deepEqual(mic, { constraints: { audio: true }, active: true });
  assert.equal(await page.evaluate(() => window.sounding()), 'running');
  await new Promise((resolve) => setTimeout(resolve, 1500));
  await press(page, 'stop');
  await page.until(() =>
    [
      ...window.composer().shadowRoot.querySelectorAll('swc-upload-attachment:not([data-error])'),
    ].some((each) => /recording-\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d\.webm/.test(each.textContent))
  );
  await page.until(() => window.chips().length === 0);
  await page.until(() => window.micsLive() === 0);
  assert.deepEqual(await page.evaluate(() => window.asked), []);
  assert.deepEqual(await page.evaluate(() => window.clickItems()), []);
  assert.equal(await page.evaluate(() => window.prompted), 0);
  assert.deepEqual(page.errors, []);
});

test('record: only inside a click; stop() finishes a WebM take and releases the microphone, cancel and an empty take discard, a second record is refused, and the Microphone switch refuses and cuts', async (t) => {
  const page = await seven(t);
  assert.deepEqual(
    await page.evaluate(() =>
      window
        .capture()
        .record('audio')
        .then(
          () => null,
          (error) => window.failed(error)
        )
    ),
    UNCLICKED
  );
  assert.equal(await page.evaluate(() => window.micCalls), 0);

  const first = await takes(page);
  await clicked(page, 'audio');
  assert.deepEqual(await outcome(page), { ok: true });
  await page.evaluate(() => {
    window.first = window.result;
  });
  await clicked(page, 'audio');
  assert.deepEqual(await outcome(page), {
    error: { name: 'InvalidStateError', message: 'SLICC is already recording from the composer' },
  });
  await recording(page, first, 6);
  const take = await page.evaluate(async () => {
    const chips = window.chips();
    const state = window.sounding();
    window.first.stop();
    const { blob, mimeType, name, durationMs } = await window.first.finished;
    return {
      chips,
      state,
      mimeType,
      name,
      durationMs,
      type: blob.type,
      size: blob.size,
      head: await window.head(blob),
    };
  });
  assert.match(take.chips[0], /^Recording microphone · you/);
  assert.equal(take.state, 'running');
  assert.equal(take.mimeType, 'audio/webm');
  assert.equal(take.type, 'audio/webm');
  assert.match(take.name, /^recording-\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d\.webm$/);
  assert.ok(take.durationMs >= 1000, String(take.durationMs));
  assert.ok(take.size > 0);
  assert.equal(take.head, '1a 45 df a3');
  await settled(page, 'the stopped take');

  const cancelled = await takes(page);
  await clicked(page, 'audio');
  assert.deepEqual(await outcome(page), { ok: true });
  await recording(page, cancelled, 1);
  await page.evaluate(() => window.result.cancel());
  assert.deepEqual(await failure(page), {
    name: 'AbortError',
    message: 'the recording was cancelled',
  });
  await settled(page, 'the cancelled take');

  await page.evaluate(() => {
    window.silent = true;
  });
  const silent = await takes(page);
  await clicked(page, 'audio');
  assert.deepEqual(await outcome(page), { ok: true });
  await recording(page, silent, 0);
  assert.equal(await page.evaluate(() => window.sounding()), 'suspended');
  await page.evaluate(() => window.result.stop());
  assert.deepEqual(await failure(page), { name: 'AbortError', message: 'nothing was recorded' });
  await page.evaluate(() => {
    window.silent = false;
  });
  await settled(page, 'the empty take');

  const cut = await takes(page);
  await clicked(page, 'audio');
  assert.deepEqual(await outcome(page), { ok: true });
  await recording(page, cut, 1);
  await page.evaluate(() => window.switchTo('microphone', false));
  assert.deepEqual(await failure(page), OFF('microphone'));
  await settled(page, 'the take the switch cut');
  const before = await page.evaluate(() => window.micCalls);
  await clicked(page, 'audio');
  assert.deepEqual(await outcome(page), { error: OFF('microphone') });
  assert.equal(await page.evaluate(() => window.micCalls), before);
  const photo = await page.evaluate(() =>
    window
      .capture()
      .record('photo')
      .then(
        () => null,
        (error) => window.failed(error)
      )
  );
  assert.equal(photo.name, 'NotSupportedError');
  await page.evaluate(() => window.switchTo('microphone', true));
  await page.until(() => window.switchedOn('microphone'));
  assert.deepEqual(await page.evaluate(() => window.asked), []);
  assert.deepEqual(await page.evaluate(() => window.clickItems()), []);
  assert.equal(await page.evaluate(() => window.prompted), 0);
  assert.deepEqual(page.errors, []);
});

test('in the composer, Stop or Microphone off while the browser’s microphone prompt is open ends the take at once with nothing attached, the late stream is stopped, and Record audio works again', async (t) => {
  const page = await seven(t);
  await chat(page);
  await page.evaluate(() => window.held());
  await openMenu(page);
  await press(page, 'record-audio');
  await page.until(() => window.chips().length === 1 && window.micCalls === 1);
  await press(page, 'stop');
  await page.until(() => window.chips().length === 0);
  await page.until(() => window.composer().recording === null);
  assert.equal(await page.evaluate(() => window.mics.length), 0);
  assert.deepEqual(await page.evaluate(() => window.attached()), []);
  await page.evaluate(() => window.micRelease());
  await page.until(() => window.mics.length === 1 && window.micsLive() === 0);
  assert.deepEqual(await page.evaluate(() => window.attached()), []);

  await openMenu(page);
  await press(page, 'record-audio');
  await page.until(() => window.chips().some((chip) => chip.startsWith('Recording microphone')));
  await new Promise((resolve) => setTimeout(resolve, 1200));
  await press(page, 'stop');
  await page.until(() =>
    window
      .attached()
      .some(
        (each) => !each.error && /recording-\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d\.webm/.test(each.text)
      )
  );
  await page.until(() => window.chips().length === 0 && window.micsLive() === 0);

  await page.evaluate(() => window.held());
  await openMenu(page);
  await press(page, 'record-audio');
  await page.until(() => window.chips().length === 1 && window.micCalls === 3);
  await page.evaluate(() => window.switchTo('microphone', false));
  await page.until(() => window.chips().length === 0);
  await page.until(() => window.attached().filter((each) => each.error).length === 1);
  assert.equal(await page.evaluate(() => window.mics.length), 2);
  await page.evaluate(() => window.micRelease());
  await page.until(() => window.mics.length === 3 && window.micsLive() === 0);
  assert.deepEqual(await page.evaluate(() => window.asked), []);
  assert.deepEqual(await page.evaluate(() => window.clickItems()), []);
  assert.deepEqual(page.errors, []);
});
