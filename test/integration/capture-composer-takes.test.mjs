import assert from 'node:assert/strict';
import { test } from 'node:test';
import { NEAR } from '../../src/seed/recording.js';
import {
  BELOW,
  CHUNK,
  chat,
  clicked,
  failure,
  LIMIT,
  OFF,
  openMenu,
  outcome,
  press,
  recording,
  settled,
  seven,
  takes,
  VIDEO,
} from './capture-composer-fixture.mjs';

async function reaches(page, what, ready, ...args) {
  try {
    return await page.until(ready, ...args);
  } catch (error) {
    const saw = await page.evaluate(() => window.state());
    assert.fail(`waited for ${what} and saw ${JSON.stringify(saw)}: ${error.message}`);
  }
}

const AUDIO = /recording-\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d\.webm/;

async function fed(page, count, what) {
  const bytes = await page.evaluate((count) => window.feed(count), count);
  return reaches(
    page,
    what,
    (bytes) => {
      const seen = window.fedState();
      return seen.read === bytes ? seen : null;
    },
    bytes
  );
}

async function warning(page, label, what) {
  return reaches(
    page,
    what,
    (label) => {
      const seen = window.fedState();
      return seen.shown === label &&
        seen.items.length === 1 &&
        seen.items[0].label === label &&
        !seen.items[0].ended &&
        seen.items[0].action === 'Stop'
        ? seen
        : null;
    },
    label
  );
}

test('a take that ends keeps its chip for 3 s as ended with Dismiss: a new take shows next to it, a switch turned off leaves it, and it goes on its own', async (t) => {
  const page = await seven(t);
  for (const [kind, past, live] of [
    ['audio', 'Recorded microphone', 'Recording microphone'],
    ['video', 'Recorded camera', 'Recording camera'],
  ]) {
    const index = await takes(page);
    await page.until(() => window.switchedOn('camera'));
    await clicked(page, kind);
    assert.deepEqual(await outcome(page), { ok: true });
    await recording(page, index, 2);
    await page.evaluate((kind) => {
      window.probe();
      window.again(kind);
    }, kind);
    await press(page, 'probe');
    await page.until(() => !!window.called);
    const { ended, both, off, failed, now } = await outcome(page);
    const shape = (list) =>
      list.map(({ label, asker, endedAt, action }) => ({
        label,
        asker,
        ended: typeof endedAt === 'number',
        action: action.label,
      }));
    const over = { label: past, asker: 'you', ended: true, action: 'Dismiss' };
    assert.deepEqual(shape(ended), [over]);
    assert.deepEqual(shape(both), [
      over,
      { label: live, asker: 'you', ended: false, action: 'Stop' },
    ]);
    assert.deepEqual(shape(off), [over]);
    assert.deepEqual(failed, OFF(kind === 'video' ? 'camera' : 'microphone'));
    assert.ok(now - ended[0].endedAt < 3000, String(now - ended[0].endedAt));
    await page.until(() => window.items().length === 0);
    const gone = await page.evaluate((endedAt) => Date.now() - endedAt, ended[0].endedAt);
    assert.ok(gone >= 2900, String(gone));
    await page.evaluate(
      (what) => window.switchTo(what, true),
      kind === 'video' ? 'camera' : 'microphone'
    );
    await settled(page, `the ${kind} take`);
  }
  assert.deepEqual(page.errors, []);
});

test('a composer take recording in one tab ends when another tab turns its switch off: it rejects with the switch, its devices stop, its chip goes from both tabs without ending, and neither tab can act on it', async (t) => {
  const a = await seven(t);
  const b = await seven(t, await a.tab());
  for (const page of [a, b]) await page.evaluate(() => window.listen());
  for (const [kind, what, chip] of [
    ['audio', 'microphone', /^Recording microphone · you · \d+:\d\d/],
    ['video', 'camera', /^Recording camera · with microphone · you · \d+:\d\d/],
  ]) {
    for (const page of [a, b])
      await page.evaluate(() => {
        window.heard.length = 0;
      });
    await a.send('Page.bringToFront');
    const index = await takes(a);
    await reaches(a, `the ${what} switch on`, (what) => window.switchedOn(what), what);
    const calls = await a.evaluate(() => window.micCalls);
    await clicked(a, kind);
    assert.deepEqual(await outcome(a), { ok: true });
    await recording(a, index, 2);
    await b.send('Page.bringToFront');
    const [there] = await reaches(
      b,
      `the other tab's live ${kind} chip with Stop`,
      (pattern) => {
        const chips = window.shown();
        return chips.length === 1 &&
          new RegExp(pattern).test(chips[0].text) &&
          !chips[0].ended &&
          chips[0].action === 'Stop'
          ? chips
          : null;
      },
      chip.source
    );
    assert.match(there.text, chip);

    await b.evaluate((what) => window.switchTo(what, false), what);
    assert.deepEqual(await failure(a), OFF(what));
    await reaches(
      a,
      `the ${kind} take's devices stopped and its recorder inactive`,
      (index) => window.micsLive() === 0 && window.take(index).recorder === 'inactive',
      index
    );
    for (const page of [a, b])
      await reaches(
        page,
        `no live item and no chip for the ${kind} take`,
        () => window.items().length === 0 && window.shown().length === 0 && !window.targets.stop()
      );
    for (const page of [a, b])
      assert.deepEqual(await page.evaluate(() => window.heard.filter((item) => item.ended)), []);
    assert.equal(await a.evaluate(() => window.micCalls), calls + 1);
    assert.deepEqual(
      await b.evaluate(() => ({ opened: window.micCalls, recorders: window.recorders.length })),
      { opened: 0, recorders: 0 }
    );

    await a.send('Page.bringToFront');
    assert.equal(await a.evaluate((what) => window.switchedOn(what), what), false);
    await clicked(a, kind);
    assert.deepEqual(await outcome(a), { error: OFF(what) });
    assert.equal(await a.evaluate(() => window.micCalls), calls + 1);
    await b.evaluate((what) => window.switchTo(what, true), what);
    await reaches(
      a,
      `the ${what} switch back on from the other tab`,
      (what) => window.switchedOn(what),
      what
    );
  }
  assert.deepEqual(await a.evaluate(() => window.asked), []);
  assert.deepEqual(await a.evaluate(() => window.clickItems()), []);
  assert.deepEqual(a.errors, []);
  assert.deepEqual(b.errors, []);
});

test('near the attachment limit the composer’s chip says so while the take keeps recording and taking chunks past the limit, only the person’s Stop ends it, and an ordinary take, cancel and a switch leave no warning', async (t) => {
  const page = await seven(t);
  await page.evaluate(([chunk, file]) => window.feeding(chunk, file), [CHUNK, LIMIT]);
  await chat(page);
  await page.evaluate(() => window.listen());
  const near = `Recording camera · ${NEAR}`;

  assert.equal(await page.evaluate(() => window.limited()), LIMIT);
  await openMenu(page);
  await press(page, 'record-video');
  await reaches(
    page,
    'the camera take recording',
    () => window.fedState().recorder === 'recording'
  );
  let seen = await fed(page, BELOW, 'the chunks below 90% read');
  assert.equal(seen.shown, 'Recording camera');
  await fed(page, 1, 'the chunk that passes 90% read');
  seen = await warning(page, near, 'the chip near the attachment limit');
  assert.equal(seen.recorder, 'recording');
  assert.equal(seen.stops, 0);
  seen = await fed(page, (2 * LIMIT) / CHUNK - BELOW - 1, 'the chunks up to twice the limit read');
  assert.equal(seen.bytes, 2 * LIMIT);
  seen = await warning(page, near, 'the chip still near the limit past it');
  assert.equal(seen.recorder, 'recording');
  assert.equal(seen.stops, 0);
  assert.equal(seen.recording, 'video');
  assert.deepEqual(await page.evaluate(() => window.composer().attachments), []);
  await press(page, 'stop');
  const over = await reaches(
    page,
    'the stopped camera take attached',
    (pattern) => {
      const found = window
        .composer()
        .attachments.find((each) => new RegExp(pattern).test(each.name));
      const card = found && window.inComposer(`swc-upload-attachment[data-id="${found.id}"]`);
      if (!card || window.composer().recording !== null) return null;
      return {
        id: found.id,
        size: found.size,
        title: card.getAttribute('title'),
        error: card.hasAttribute('data-error'),
        seen: window.fedState(),
      };
    },
    VIDEO.source
  );
  assert.equal(over.seen.stops, 1);
  assert.equal(over.size, 2 * LIMIT + CHUNK);
  assert.equal(over.size, over.seen.bytes);
  assert.equal(over.error, true);
  assert.equal(over.title, 'Too large: attachments are limited to 8.0 MB');
  await reaches(
    page,
    'the ended camera chip',
    () => window.fedState().items[0]?.label === 'Recorded camera'
  );
  await reaches(page, 'the camera take’s devices released', () => window.micsLive() === 0);
  await page.evaluate((id) => window.composer().detach(id), over.id);
  await page.until(() => window.items().length === 0);

  await page.evaluate(() => {
    window.heard.length = 0;
  });
  await openMenu(page);
  await press(page, 'record-audio');
  await reaches(
    page,
    'the microphone take recording',
    () => window.fedState().recorder === 'recording'
  );
  seen = await fed(page, 4, 'the small take read');
  assert.equal(seen.shown, 'Recording microphone');
  await press(page, 'stop');
  const small = await reaches(
    page,
    'the small microphone take attached',
    (pattern) => {
      const found = window
        .composer()
        .attachments.find((each) => new RegExp(pattern).test(each.name));
      if (!found || window.composer().recording !== null) return null;
      return {
        id: found.id,
        size: found.size,
        errors: window.attached().filter((each) => each.error),
      };
    },
    AUDIO.source
  );
  assert.equal(small.size, 5 * CHUNK);
  assert.deepEqual(small.errors, []);
  await reaches(
    page,
    'the ended microphone chip',
    () => window.fedState().items[0]?.label === 'Recorded microphone'
  );
  assert.equal(
    await page.evaluate((near) => window.heard.some((item) => item.label.includes(near)), NEAR),
    false
  );
  await page.evaluate((id) => window.composer().detach(id), small.id);
  await page.until(() => window.items().length === 0);

  await clicked(page, 'video');
  assert.deepEqual(await outcome(page), { ok: true });
  await fed(page, BELOW + 1, 'the take to cancel read past 90%');
  await warning(page, near, 'the take to cancel near the limit');
  await page.evaluate(() => window.result.cancel());
  assert.deepEqual(await failure(page), {
    name: 'AbortError',
    message: 'the recording was cancelled',
  });
  await reaches(
    page,
    'no chip and no warning after cancel',
    () => window.items().length === 0 && window.fedState().shown === null
  );

  await clicked(page, 'video');
  assert.deepEqual(await outcome(page), { ok: true });
  await fed(page, BELOW + 1, 'the take to switch off read past 90%');
  await warning(page, near, 'the take to switch off near the limit');
  await page.evaluate(() => window.switchTo('camera', false));
  assert.deepEqual(await failure(page), OFF('camera'));
  await reaches(
    page,
    'no chip and no warning after the switch',
    () => window.items().length === 0 && window.fedState().shown === null
  );
  await page.evaluate(() => window.switchTo('camera', true));
  await settled(page, 'the takes near the limit');
  assert.equal(
    await page.evaluate(
      () => document.querySelector('slicc-app').model.agent.attachmentLimits?.()?.file
    ),
    LIMIT
  );
  assert.deepEqual(await page.evaluate(() => window.asked), []);
  assert.deepEqual(await page.evaluate(() => window.clickItems()), []);
});
