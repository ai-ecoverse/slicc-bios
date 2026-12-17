import assert from 'node:assert/strict';
import { test } from 'node:test';
import { boot, run, shows } from './bios.mjs';
import { freshChrome, helpers, press, videoDevices } from './capture-fixture.mjs';
import { shoot } from './shots.mjs';

test('a typed video asks the picker for shared sound only with -A', async (t) => {
  const page = await freshChrome(t);
  await page.send('Page.addScriptToEvaluateOnNewDocument', { source: helpers + videoDevices });
  await boot(page);
  for (const [name, flag] of [
    ['silent', ''],
    ['sound', '-A'],
  ]) {
    await run(
      page,
      `screencapture -V 0.5 ${flag} /tmp/${name}.webm; echo "${name} $?"; wc -c /tmp/${name}.webm`
    );
    await shows(page, `${name} 0`);
  }
  const constraints = await page.evaluate(() => window.displayOpened);
  assert.deepEqual(
    constraints.map((value) => value.audio),
    [false, true]
  );
  for (const value of constraints) {
    assert.equal(value.selfBrowserSurface, 'exclude');
    assert.equal(value.surfaceSwitching, 'exclude');
    assert.equal(value.preferCurrentTab, false);
  }
  assert.deepEqual(await page.evaluate(() => window.micOpened), []);
  assert.equal(await page.evaluate(() => window.prompted), 0);
  assert.deepEqual(page.errors, []);
});

test('shared sound is named before the picker, and Cancel opens nothing', async (t) => {
  const page = await freshChrome(t);
  await page.send('Page.addScriptToEvaluateOnNewDocument', { source: helpers + videoDevices });
  await boot(page);
  await run(page, 'sleep 8; screencapture -V 5 -A /tmp/sound.webm; echo "sound cancelled $?"');
  await page.until(() => !!window.findConfirm());
  assert.match(
    await page.evaluate(() => window.findConfirm().shadowRoot.textContent),
    /Capture the screen\?.*A program asks SLICC to capture your screen and its sound\. You pick what to share next\./s
  );
  await shoot(page, 'capture-sound-prompt');
  await press(page, 'cancel');
  await shows(page, 'user cancelled, permission denied, or the surface is protected');
  await shows(page, 'sound cancelled 1');
  assert.deepEqual(await page.evaluate(() => window.displayOpened), []);
  assert.deepEqual(await page.evaluate(() => window.micOpened), []);
  assert.deepEqual(page.errors, []);
});

test('screen, shared sound and microphone use one duration-bearing prompt, and Cancel opens neither device', async (t) => {
  const page = await freshChrome(t);
  await page.send('Page.addScriptToEvaluateOnNewDocument', { source: helpers + videoDevices });
  await boot(page);
  await run(page, 'sleep 8; screencapture -V 5 -A -g /tmp/mic.webm; echo "mic cancelled $?"');
  await page.until(() => !!window.findConfirm());
  assert.match(
    await page.evaluate(() => window.findConfirm().shadowRoot.textContent),
    /Capture the screen and microphone\?.*A program asks SLICC to capture your screen and its sound, and record from your microphone for up to 5 seconds\. You pick what to share next\./s
  );
  await shoot(page, 'capture-microphone-prompt');
  await press(page, 'cancel');
  await shows(page, 'user cancelled, permission denied, or the surface is protected');
  await shows(page, 'mic cancelled 1');
  assert.equal(await page.evaluate(() => window.prompted), 1);
  assert.deepEqual(await page.evaluate(() => window.displayOpened), []);
  assert.deepEqual(await page.evaluate(() => window.micOpened), []);
  assert.deepEqual(page.errors, []);
});
