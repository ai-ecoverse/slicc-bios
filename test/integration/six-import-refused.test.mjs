import assert from 'node:assert/strict';
import { test } from 'node:test';
import { agentUp, ready } from './bios.mjs';
import { listed, moved, pressNotice, sh, state } from './six-import-fixture.mjs';

const still = (page) =>
  page.within(30000, () => {
    const seen = (globalThis.sliccShotFrames ??= new WeakMap());
    const frames = [];
    const walk = (root) => {
      for (const node of root.querySelectorAll('*')) {
        if (node.localName === 'iframe') frames.push(node);
        if (node.shadowRoot) walk(node.shadowRoot);
      }
    };
    walk(document);
    const now = performance.now();
    let ready = document.getAnimations().every((animation) => animation.playState !== 'running');
    for (const frame of frames) {
      if (!seen.has(frame)) {
        const entry = { found: now, loaded: null };
        frame.addEventListener('load', () => {
          entry.loaded = performance.now();
        });
        seen.set(frame, entry);
      }
      const { found, loaded } = seen.get(frame);
      if (now - found < 1000 || (loaded !== null && now - loaded < 300)) ready = false;
    }
    return ready;
  });

async function shots(page, name) {
  await page.evaluate(() => document.querySelector('slicc-app').show('chat'));
  const color = (want) =>
    page.evaluate((want) => {
      const shell = document.querySelector('slicc-app');
      if (shell.color !== want) shell.toggleColor();
      return shell.color;
    }, want);
  await color('light');
  await still(page);
  await page.screenshot(new URL(`${name}-light.png`, page.dir));
  await color('dark');
  await still(page);
  await page.screenshot(new URL(`${name}-dark.png`, page.dir));
  await color('light');
  await page.send('Emulation.setDeviceMetricsOverride', {
    width: 420,
    height: 800,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await page.until(() => document.querySelector('slicc-app')?.screen === 'phone');
  await page.evaluate(() => document.querySelector('slicc-app').show('chat'));
  await still(page);
  await page.screenshot(new URL(`${name}-420.png`, page.dir));
  await page.send('Emulation.clearDeviceMetricsOverride');
  await page.until(() => document.querySelector('slicc-app')?.screen === 'desktop');
}

test('when the agent refuses the export, seven keeps the hand-off key, says so, leaves the files in /slicc-fs, and Stop trying drops the key for good', {
  timeout: 30 * 60 * 1000,
}, async (t) => {
  state.mode = 'tamper';
  const { page, dir } = await moved(t);
  const shown = await page.within(5 * 60 * 1000, () => {
    const found = document
      .querySelector('slicc-app')
      ?.model?.notices?.list()
      .find(({ id }) => id === 'six-import');
    return found ? { tone: found.tone, title: found.title, body: found.body } : null;
  });
  assert.equal(shown.tone, 'warning');
  assert.equal(shown.title, 'Your SLICC 6 cones aren’t in SLICC 7 yet');
  assert.match(
    shown.body,
    /^SLICC 7 couldn’t import what SLICC 6 left in this browser: .+\. SLICC 7 tries again the next time it starts\. Stop trying leaves SLICC 6’s files where they are\.$/
  );
  assert.equal(await page.evaluate(() => localStorage.getItem('slicc-os.six-import')), dir);
  const kept = await sh(
    page,
    `cat /slicc-fs/home/user/notes.txt; test -e ${dir}manifest.json && echo export-kept; test ! -e /root/v6/home-user/notes.txt && echo not-moved`
  );
  assert.equal(kept.out, 'six notes\nexport-kept\nnot-moved\n', kept.out);
  await shots(page, 'six-import-failed');
  await pressNotice(page, '[data-notice="six-import"] [data-action="six-import-stop"]');
  await page.within(30000, () => localStorage.getItem('slicc-os.six-import') === null);
  assert.equal(await listed(page), false);
  await page.reload();
  await ready(page);
  await agentUp(page);
  assert.equal(await page.evaluate(() => localStorage.getItem('slicc-os.six-import')), null);
  assert.equal(await listed(page), false);
  const left = await sh(
    page,
    `cat /slicc-fs/home/user/notes.txt; test -e ${dir}manifest.json && echo export-kept`
  );
  assert.equal(left.out, 'six notes\nexport-kept\n', left.out);
  assert.deepEqual(page.errors, []);
});
