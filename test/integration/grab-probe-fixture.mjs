import { test } from 'node:test';
import { boot, run, screen, shows } from './bios.mjs';
import { freshChrome, helpers, press, target } from './capture-fixture.mjs';

const ROUNDS = 8;

const recorder = `
  window.grabs = [];
  window.seen = [];
  addEventListener('visibilitychange', () => window.seen.push([Math.round(performance.now()), document.visibilityState]));
  const display = navigator.mediaDevices.getDisplayMedia.bind(navigator.mediaDevices);
  navigator.mediaDevices.getDisplayMedia = async (...args) => {
    const stream = await display(...args);
    window.shared = performance.now();
    return stream;
  };
  const grab = ImageCapture.prototype.grabFrame;
  ImageCapture.prototype.grabFrame = async function () {
    const tries = [];
    const from = Math.round(performance.now() - window.shared);
    const done = (got) => window.grabs.push({ got, from, tries, seen: window.seen.filter(([at]) => at >= window.shared - 500).map(([at, state]) => [Math.round(at - window.shared), state]) });
    for (let n = 0; n < 8; n += 1) {
      const began = performance.now();
      const note = (how) => tries.push({ how, ms: Math.round(performance.now() - began), muted: this.track.muted, state: this.track.readyState });
      try {
        const bitmap = await grab.call(this);
        note('frame');
        done(true);
        return bitmap;
      } catch (error) {
        note(error === undefined ? 'nothing' : error.name + ': ' + error.message);
        if (error !== undefined) break;
      }
    }
    done(false);
    throw new Error('no frame in the probe');
  };
`;

export const probe = (arm) =>
  test(`probe: what grabFrame gives a delayed capture, ${arm}`, async (t) => {
    const page = await freshChrome(t);
    await page.send('Page.addScriptToEvaluateOnNewDocument', { source: helpers });
    await page.send('Page.addScriptToEvaluateOnNewDocument', { source: recorder });
    await boot(page);
    await target();
    for (let round = 1; round <= ROUNDS; round += 1) {
      await run(
        page,
        `clear; sleep 7; screencapture -x /tmp/r${round}.png; echo "r${round}" "exit $?"`
      );
      await page.until(() => !!window.findConfirm());
      await page.send('Emulation.setDeviceMetricsOverride', {
        width: 420,
        height: 800,
        deviceScaleFactor: 1,
        mobile: false,
      });
      await page.until(() => document.querySelector('slicc-app').screen === 'phone');
      await page.send('Emulation.clearDeviceMetricsOverride');
      await page.until(() => document.querySelector('slicc-app').screen === 'desktop');
      await press(page, 'action');
      if (arm === 'left alone') await page.until((round) => window.grabs.length >= round, round);
      await shows(page, `r${round} exit `);
      const said = /r\d+ exit (\d+)/.exec(await screen(page))?.[1];
      const grab = await page.evaluate(() => window.grabs.at(-1));
      console.log(`PROBE ${arm} ${round}: exit ${said} ${JSON.stringify(grab)}`);
    }
  });
