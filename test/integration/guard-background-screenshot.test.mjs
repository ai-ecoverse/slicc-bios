import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { connect } from '@ai-ecoverse/slicc-shared-web/harness';
import { devtoolsConnection } from '../../src/seed/cdp.js';
import { guardProtected } from '../../src/seed/guard.js';
import { devtools, launch } from './chrome.mjs';
import { markerPixels } from './guard-paint-pixels.mjs';

const chrome = await launch();
after(() => chrome.close());
const url = new URL('/settled.html', chrome.url);
chrome.overrides.set(url.pathname, '<!doctype html><title>Static</title><body bgcolor="#ff00ff">');
url.hostname = 'localhost';
const { browser } = await devtools(chrome);
const guard = guardProtected(await devtoolsConnection(browser), 'https://seven.sliccy.ai');
const client = await connect({
  ...guard,
  listen(message, closed) {
    guard.onmessage = message;
    guard.onclose = closed;
  },
});
after(() => client.close());

for (const background of [undefined, true]) {
  test(`a settled guard-created tab screenshots without taking focus (background=${background ?? 'default'})`, async (t) => {
    const front = await chrome.cdp.send('Target.createTarget', { url: 'about:blank' });
    t.after(() => chrome.cdp.send('Target.closeTarget', front));
    const observer = await chrome.cdp.send('Target.attachToTarget', { ...front, flatten: true });
    const observe = async (expression) =>
      (await chrome.cdp.send('Runtime.evaluate', { expression }, observer.sessionId)).result.value;
    await observe('onblur = document.onvisibilitychange = () => { window.lostFocus = true }');
    const focused = 'document.hasFocus() && !document.hidden && !window.lostFocus';
    assert.equal(await observe(focused), true, 'the observer tab starts in front');

    const tab = await client.send('Target.createTarget', { url: 'about:blank', background });
    t.after(() => chrome.cdp.send('Target.closeTarget', tab));
    const { sessionId } = await client.send('Target.attachToTarget', { ...tab, flatten: true });
    await client.send('Page.enable', {}, sessionId);
    await client.send('Page.navigate', { url: url.href }, sessionId);
    await t.waitFor(
      async () => {
        const { result } = await client.send(
          'Runtime.evaluate',
          {
            expression: `document.title === 'Static' && document.readyState === 'complete' && performance.now() - performance.getEntriesByType('navigation')[0].loadEventEnd >= 2000`,
          },
          sessionId
        );
        assert.equal(result.value, true, 'the static document has been loaded for two seconds');
      },
      { timeout: 15000, interval: 100 }
    );

    const start = performance.now();
    const { data } = await client.send(
      'Page.captureScreenshot',
      { format: 'png' },
      sessionId,
      6000
    );
    t.diagnostic(
      `settled background capture answered in ${Math.round(performance.now() - start)} ms`
    );
    assert.ok(markerPixels(data) > 1000, 'the screenshot shows the static page');
    assert.equal(await observe(focused), true, 'the observer tab never lost focus or visibility');
  });
}
