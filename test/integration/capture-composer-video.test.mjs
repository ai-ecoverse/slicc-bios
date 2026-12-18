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
  VIDEO,
} from './capture-composer-fixture.mjs';

test('the composer’s Record video records the camera with the microphone inside the click with no consent, and Stop attaches a WebM and leaves an ended chip', async (t) => {
  const page = await seven(t);
  assert.deepEqual(await page.evaluate(() => window.capture().kinds), ['audio', 'video']);
  await chat(page);
  await openMenu(page);
  await press(page, 'record-video');
  await page.until(() => window.chips().some((chip) => chip.startsWith('Recording camera')));
  assert.match(
    (await page.evaluate(() => window.chips()))[0],
    /^Recording camera · with microphone · you · \d+:\d\d/
  );
  const opened = await page.evaluate(() =>
    window.mics.map(({ constraints, active }) => ({ constraints, active }))
  );
  assert.deepEqual(opened, [{ constraints: { video: true, audio: true }, active: true }]);
  await recording(page, 0, 4);
  await press(page, 'stop');
  await page.until(
    (pattern) =>
      window.attached().some((each) => !each.error && new RegExp(pattern).test(each.text)),
    VIDEO.source
  );
  await page.until(() => window.micsLive() === 0);
  const seen = await page.until(() => {
    const [chip] = window.shown();
    if (!chip?.ended) return null;
    const [item] = window.items();
    const button = window.targets.stop();
    button.click();
    return { chip, item, after: window.items().length, early: Date.now() - item.endedAt };
  });
  assert.match(seen.chip.text, /^Recorded camera · with microphone · you · Ended/);
  assert.doesNotMatch(seen.chip.text, /\d+:\d\d/);
  assert.equal(seen.chip.action, 'Dismiss');
  assert.equal(seen.item.label, 'Recorded camera');
  assert.equal(seen.item.action.label, 'Dismiss');
  assert.equal(seen.after, 0);
  assert.ok(seen.early < 3000, String(seen.early));
  await page.until(() => window.chips().length === 0);
  assert.deepEqual(await page.evaluate(() => window.asked), []);
  assert.deepEqual(await page.evaluate(() => window.clickItems()), []);
  assert.equal(await page.evaluate(() => window.prompted), 0);
  assert.deepEqual(page.errors, []);
});

test('record video: only inside a click, one take at a time, stop() finishes a WebM, cancel discards, and the Camera and Microphone switches each refuse it and cut it', async (t) => {
  const page = await seven(t);
  assert.deepEqual(
    await page.evaluate(() =>
      window
        .capture()
        .record('video')
        .then(
          () => null,
          (error) => window.failed(error)
        )
    ),
    UNCLICKED
  );
  assert.equal(await page.evaluate(() => window.micCalls), 0);

  const first = await takes(page);
  await clicked(page, 'video');
  assert.deepEqual(await outcome(page), { ok: true });
  await page.evaluate(() => {
    window.first = window.result;
  });
  for (const kind of ['video', 'audio']) {
    await clicked(page, kind);
    assert.deepEqual(await outcome(page), {
      error: { name: 'InvalidStateError', message: 'SLICC is already recording from the composer' },
    });
  }
  assert.equal(await page.evaluate(() => window.micCalls), 1);
  await recording(page, first, 4);
  const take = await page.evaluate(async () => {
    window.first.stop();
    const { blob, mimeType, name, durationMs } = await window.first.finished;
    return {
      mimeType,
      name,
      durationMs,
      type: blob.type,
      size: blob.size,
      head: await window.head(blob),
    };
  });
  assert.equal(take.mimeType, 'video/webm');
  assert.equal(take.type, 'video/webm');
  assert.match(take.name, /^video-\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d\.webm$/);
  assert.ok(take.durationMs > 0);
  assert.ok(take.size > 0);
  assert.equal(take.head, '1a 45 df a3');
  await settled(page, 'the stopped video');

  const cancelled = await takes(page);
  await clicked(page, 'video');
  assert.deepEqual(await outcome(page), { ok: true });
  await recording(page, cancelled, 1);
  await page.evaluate(() => window.result.cancel());
  assert.deepEqual(await failure(page), {
    name: 'AbortError',
    message: 'the recording was cancelled',
  });
  await page.until(() => window.items().length === 0);
  await settled(page, 'the cancelled video');

  for (const what of ['camera', 'microphone']) {
    const index = await takes(page);
    await page.until((what) => window.switchedOn(what), what);
    await clicked(page, 'video');
    assert.deepEqual(await outcome(page), { ok: true });
    await recording(page, index, 1);
    await page.evaluate((what) => window.switchTo(what, false), what);
    assert.equal(await page.evaluate(() => window.items().length), 0);
    assert.deepEqual(await failure(page), OFF(what));
    await settled(page, `the video the ${what} switch cut`);
    const before = await page.evaluate(() => window.micCalls);
    await clicked(page, 'video');
    assert.deepEqual(await outcome(page), { error: OFF(what) });
    assert.equal(await page.evaluate(() => window.micCalls), before);
    await page.evaluate((what) => window.switchTo(what, true), what);
  }
  assert.deepEqual(await page.evaluate(() => window.asked), []);
  assert.deepEqual(await page.evaluate(() => window.clickItems()), []);
  assert.equal(await page.evaluate(() => window.prompted), 0);
  assert.deepEqual(page.errors, []);
});

test('in the composer, Stop or Camera off while the browser’s camera prompt is open ends the video take at once with nothing attached, the late stream is stopped, and Record video works again', async (t) => {
  const page = await seven(t);
  await chat(page);
  await page.evaluate(() => window.held());
  await openMenu(page);
  await press(page, 'record-video');
  await page.until(() => window.chips().length === 1 && window.micCalls === 1);
  await press(page, 'stop');
  await page.until(() => window.chips().length === 0);
  await page.until(() => window.composer().recording === null);
  assert.deepEqual(await page.evaluate(() => window.items()), []);
  await page.evaluate(() => window.micRelease());
  await page.until(() => window.mics.length === 1 && window.micsLive() === 0);
  assert.deepEqual(await page.evaluate(() => window.attached()), []);

  const index = await takes(page);
  await openMenu(page);
  await press(page, 'record-video');
  await page.until(() => window.chips().some((chip) => chip.startsWith('Recording camera')));
  await recording(page, index, 2);
  await press(page, 'stop');
  await page.until(
    (pattern) =>
      window.attached().some((each) => !each.error && new RegExp(pattern).test(each.text)),
    VIDEO.source
  );
  await page.until(() => window.chips().length === 0 && window.micsLive() === 0);

  await page.evaluate(() => window.held());
  await openMenu(page);
  await press(page, 'record-video');
  await page.until(() => window.chips().length === 1 && window.micCalls === 3);
  await page.evaluate(() => window.switchTo('camera', false));
  await page.until(() => window.chips().length === 0);
  await page.until(() => window.attached().filter((each) => each.error).length === 1);
  await page.evaluate(() => window.micRelease());
  await page.until(() => window.mics.length === 3 && window.micsLive() === 0);
  assert.deepEqual(await page.evaluate(() => window.asked), []);
  assert.deepEqual(await page.evaluate(() => window.clickItems()), []);
  assert.deepEqual(page.errors, []);
});
