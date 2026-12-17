import assert from 'node:assert/strict';
import { test } from 'node:test';
import { clicked, OFF, outcome, seven, UNCLICKED } from './capture-composer-fixture.mjs';

test('still: only inside a click; the picker runs through the screen guards with a Taking a photo chip, seven’s own page is refused, and the Screen switch refuses and cuts', async (t) => {
  const page = await seven(t);
  assert.deepEqual(
    await page.evaluate(() =>
      window
        .capture()
        .still()
        .then(
          () => null,
          (error) => window.failed(error)
        )
    ),
    UNCLICKED
  );
  assert.equal(await page.evaluate(() => window.displays.length), 0);

  await page.evaluate(() => {
    window.hold = new Promise((resolve) => {
      window.release = resolve;
    });
  });
  await clicked(page, 'still');
  await page.until(() => window.chips().length > 0);
  const chips = await page.evaluate(() => window.chips());
  await page.evaluate(() => {
    window.hold = null;
    window.release();
  });
  assert.deepEqual(await outcome(page), { ok: true });
  const shot = await page.evaluate(async () => {
    const { blob, mimeType, name } = window.result;
    const [display] = window.displays;
    return {
      mimeType,
      name,
      type: blob.type,
      head: await window.head(blob),
      constraints: display.constraints,
      active: display.active,
      ended: display.track.readyState,
    };
  });
  assert.match(chips[0], /^Taking a photo · you/);
  assert.equal(shot.mimeType, 'image/png');
  assert.equal(shot.type, 'image/png');
  assert.match(shot.name, /^screenshot-\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d\.png$/);
  assert.equal(shot.head, '89 50 4e 47');
  assert.equal(shot.constraints.selfBrowserSurface, 'exclude');
  assert.equal(shot.constraints.surfaceSwitching, 'exclude');
  assert.equal(shot.constraints.preferCurrentTab, false);
  assert.equal(shot.constraints.audio, false);
  assert.equal(shot.active, true);
  assert.equal(shot.ended, 'ended');
  await page.until(() => window.chips().length === 0);

  await page.evaluate(() => {
    window.handle = { handle: 'slicc-seven', origin: location.origin };
  });
  await clicked(page, 'still');
  assert.deepEqual(await outcome(page), {
    error: { name: 'NotAllowedError', message: "SLICC doesn't capture its own pages or the vault" },
  });
  assert.equal(await page.evaluate(() => window.displays.at(-1).track.readyState), 'ended');
  await page.evaluate(() => {
    window.handle = { handle: 'ordinary', origin: 'https://example.test' };
  });
  await page.until(() => window.chips().length === 0);

  await page.evaluate(() => {
    window.hold = new Promise((resolve) => {
      window.release = resolve;
    });
  });
  await clicked(page, 'still');
  await page.until(() => window.chips().length > 0);
  await page.evaluate(() => window.switchTo('screen', false));
  assert.deepEqual(await outcome(page), { error: OFF('screen') });
  await page.until(() => window.chips().length === 0);
  await page.evaluate(() => {
    window.hold = null;
    window.release();
  });
  await page.until(() => window.displays.at(-1).track.readyState === 'ended');
  const before = await page.evaluate(() => window.displays.length);
  await clicked(page, 'still');
  assert.deepEqual(await outcome(page), { error: OFF('screen') });
  assert.equal(await page.evaluate(() => window.displays.length), before);
  assert.deepEqual(await page.evaluate(() => window.asked), []);
  assert.deepEqual(await page.evaluate(() => window.clickItems()), []);
  assert.equal(await page.evaluate(() => window.prompted), 0);
  assert.deepEqual(page.errors, []);
});
