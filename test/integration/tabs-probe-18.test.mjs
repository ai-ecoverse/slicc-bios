import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { after, test } from 'node:test';
import { boot, prompt, run, screen, shows } from './bios.mjs';
import { launch } from './chrome.mjs';

const chrome = await launch();
after(() => chrome.close());
chrome.overrides.set(
  '/seed/tabs.js',
  await readFile(new URL('./tabs-probe-src.js', import.meta.url), 'utf8')
);

const role = (page) => page.evaluate(() => document.querySelector('slicc-app').model.tabs?.state());

const watch = () => {
  const t0 = performance.now();
  window.pageProbe = [];
  const note = (what, extra = {}) =>
    window.pageProbe.push({ t: Math.round(performance.now() - t0), what, ...extra });
  window.probeMark = (what) => note(what);
  const app = document.querySelector('slicc-app');
  const seen = new WeakSet();
  let last = '';
  setInterval(() => {
    const now = JSON.stringify(app.model.tabs?.state() ?? null);
    if (now !== last) note('role', { state: now });
    last = now;
    for (const term of document.querySelectorAll('slicc-terminal')) {
      if (seen.has(term)) continue;
      seen.add(term);
      note('terminal', { cols: term.cols, rows: term.rows });
      term.addEventListener('resize', (event) => note('term resize', event.detail));
      term.addEventListener('ready', (event) => note('term ready', event.detail));
      new ResizeObserver(() => {
        const { width, height } = term.getBoundingClientRect();
        note('box', {
          w: Math.round(width),
          h: Math.round(height),
          cols: term.cols,
          rows: term.rows,
        });
      }).observe(term);
    }
  }, 10);
  const dock = app.dock;
  for (const event of [
    'onDidAddPanel',
    'onDidRemovePanel',
    'onDidLayoutChange',
    'onDidActivePanelChange',
  ])
    dock.api[event]?.((detail) => note(event, { panel: detail?.id ?? detail?.panel?.id ?? null }));
};

const dump = async (page, label) => {
  const out = await page
    .evaluate(() => ({
      kernel: globalThis.tabsProbe ?? [],
      page: globalThis.pageProbe ?? [],
    }))
    .catch((error) => ({ error: error.message }));
  console.log(`PROBE ${label} ${JSON.stringify(out)}`);
};

test('a second tab follows the first on one kernel, and takes over when the first closes', async (t) => {
  const a = await chrome.page(t);
  await boot(a);
  const b = await a.tab();
  await boot(b);
  await a.until(() => document.querySelector('slicc-app').model.tabs?.state().role === 'owner');
  await b.until(() => document.querySelector('slicc-app').model.tabs?.state().role === 'follower');
  assert.deepEqual(await role(b), { role: 'follower', stalled: false, skew: null });
  await b.evaluate(watch);

  const front = async (page) => {
    await page.send('Page.bringToFront');
    await shows(page, prompt);
  };
  try {
    await front(a);
    await run(a, 'echo from-the-owner > /tmp/pr17; sleep 300 & echo wrote-$((40+1))');
    await shows(a, 'wrote-41');
    await front(b);
    await run(b, 'cat /tmp/pr17');
    await shows(b, 'from-the-owner');
    await run(b, 'pgrep -f "sleep 300" > /dev/null && echo seen-$((40+2))');
    await shows(b, 'seen-42');
    await run(b, 'pkill -f "sleep 300"; pgrep -f "sleep 300" || echo gone-$((40+3))');
    await shows(b, 'gone-43');

    await a.close();
    await shows(b, 'SLICC closed', 30000);
    await b.evaluate(() => window.probeMark('typing'));
    await run(b, 'echo once-$((20+2))');
    await b.evaluate(() => window.probeMark('typed'));
    await b.within(
      30000,
      () => document.querySelector('slicc-app').model.tabs?.state().role === 'owner'
    );
    await b.evaluate(() => window.probeMark('owner'));
    await shows(b, 'once-22', 30000);
    const text = await screen(b);
    const count = text.split('echo once-$((20+2))').length;
    console.log(
      `PROBE verdict ${count === 2 ? 'clean' : 'garbled'} ${JSON.stringify(text.slice(0, 1200))}`
    );
    await dump(b, count === 2 ? 'clean' : 'garbled');
    assert.equal(count, 2, text);
    assert.doesNotMatch(text, /slicc:\s*\[the tab running SLICC closed/);
    await run(b, 'echo after-$((40+4))');
    await shows(b, 'after-44', 30000);
    assert.deepEqual(b.errors, []);
  } catch (error) {
    await dump(b, 'failed');
    throw error;
  }
});
