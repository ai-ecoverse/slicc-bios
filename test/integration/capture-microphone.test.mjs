import assert from 'node:assert/strict';
import { test } from 'node:test';
import { boot, run, shows } from './bios.mjs';
import { freshChrome, helpers, press, videoDevices } from './capture-fixture.mjs';

test('after Choose, a denied microphone closes every display track and writes no capture file', async (t) => {
  const page = await freshChrome(t);
  await page.send('Page.addScriptToEvaluateOnNewDocument', { source: helpers + videoDevices });
  await boot(page);
  await run(
    page,
    'sleep 8; screencapture -V 5 -g /tmp/denied-mic.webm; echo "mic denied $?"; if test -e /tmp/denied-mic.webm; then echo "mic denied file exists"; else echo "mic denied file absent"; fi'
  );
  await page.until(() => !!window.findConfirm());
  assert.match(
    await page.evaluate(() => window.findConfirm().shadowRoot.textContent),
    /Capture the screen and microphone\?.*record from your microphone for up to 5 seconds\./s
  );
  assert.deepEqual(await page.evaluate(() => window.displayOpened), []);
  assert.deepEqual(await page.evaluate(() => window.micOpened), []);
  await press(page, 'action');
  await shows(page, 'mic denied 1');
  await shows(page, 'mic denied file absent');
  assert.equal(await page.evaluate(() => window.displayOpened.length), 1);
  assert.deepEqual(await page.evaluate(() => window.micOpened), [{ audio: true, video: false }]);
  assert.equal(await page.evaluate(() => window.displayStopped), 1);
  assert.deepEqual(
    await page.evaluate(() => window.displayTracks.map((track) => track.readyState)),
    ['ended']
  );
  assert.equal(await page.evaluate(() => window.prompted), 1);
  assert.deepEqual(page.errors, []);
});

test('typed -g and -G in an active tab request only the default or exact named microphone', async (t) => {
  const page = await freshChrome(t);
  await page.send('Page.addScriptToEvaluateOnNewDocument', { source: helpers + videoDevices });
  await boot(page);
  for (const [name, flag] of [
    ['default', '-g'],
    ['named', '-G dummy-mic'],
  ]) {
    await run(page, `screencapture -V 1 ${flag} /tmp/${name}.webm; echo "${name} mic $?"`);
    await shows(page, `${name} mic 1`);
  }
  assert.deepEqual(await page.evaluate(() => window.micOpened), [
    { audio: true, video: false },
    { audio: { deviceId: { exact: 'dummy-mic' } }, video: false },
  ]);
  assert.deepEqual(await page.evaluate(() => window.displayOpened.map((value) => value.audio)), [
    false,
    false,
  ]);
  assert.equal(await page.evaluate(() => window.prompted), 0);
  assert.deepEqual(page.errors, []);
});
