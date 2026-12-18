import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { boot, prompt, run, screen, shows } from './bios.mjs';
import { launch } from './chrome.mjs';

const chrome = await launch();
after(() => chrome.close());

const role = (page) => page.evaluate(() => document.querySelector('slicc-app').model.tabs?.state());

test('a second tab follows the first on one kernel, and takes over when the first closes', async (t) => {
  const a = await chrome.page(t);
  await boot(a);
  const b = await a.tab();
  await boot(b);
  await a.until(() => document.querySelector('slicc-app').model.tabs?.state().role === 'owner');
  await b.until(() => document.querySelector('slicc-app').model.tabs?.state().role === 'follower');
  assert.deepEqual(await role(b), { role: 'follower', stalled: false, skew: null });
  await b.evaluate(() => {
    const { dock } = document.querySelector('slicc-app');
    window.panelsAdded = [];
    dock.api.onDidAddPanel((panel) => window.panelsAdded.push(panel.id));
  });

  const front = async (page) => {
    await page.send('Page.bringToFront');
    await shows(page, prompt);
  };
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
  await run(b, 'echo once-$((20+2))');
  await b.within(
    30000,
    () => document.querySelector('slicc-app').model.tabs?.state().role === 'owner'
  );
  await shows(b, 'once-22', 30000);
  const text = await screen(b);
  assert.equal(text.split('echo once-$((20+2))').length, 2, text);
  assert.deepEqual(
    await b.evaluate(async () => {
      await document.querySelector('slicc-app').updateComplete;
      return window.panelsAdded;
    }),
    [],
    'taking over the kernel opens no panel: this tab already booted'
  );
  assert.doesNotMatch(text, /slicc:\s*\[the tab running SLICC closed/);
  await run(b, 'echo after-$((40+4))');
  await shows(b, 'after-44', 30000);
  assert.deepEqual(b.errors, []);
});

test('a follower hears that a frozen owner stalls, and that it answers again', async (t) => {
  const a = await chrome.page(t);
  await boot(a);
  const b = await a.tab();
  await boot(b);
  await b.until(() => document.querySelector('slicc-app').model.tabs?.state().role === 'follower');
  await a.send('Page.setWebLifecycleState', { state: 'frozen' });
  await b.within(10000, () => document.querySelector('slicc-app').model.tabs.state().stalled);
  await a.send('Page.setWebLifecycleState', { state: 'active' });
  await b.within(10000, () => !document.querySelector('slicc-app').model.tabs.state().stalled);
  assert.deepEqual(await role(a), { role: 'owner', stalled: false, skew: null });
  assert.deepEqual(a.errors, []);
  assert.deepEqual(b.errors, []);
});

test('each tab sizes its own shell: the owner at 1280, a follower at 420 with Chat open', async (t) => {
  const a = await chrome.page(t);
  await boot(a);
  const b = await a.tab();
  await boot(b);
  await b.until(() => document.querySelector('slicc-app').model.tabs?.state().role === 'follower');
  const size = (page) =>
    page.evaluate(() => {
      const { dock } = document.querySelector('slicc-app');
      const id = dock.api.panels
        .map((panel) => panel.id)
        .findLast((p) => p.startsWith('terminal:'));
      const { rows, cols } = dock.content(id).screen;
      return `${rows} ${cols}`;
    });
  await b.send('Emulation.setDeviceMetricsOverride', {
    width: 420,
    height: 800,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await b.until(() => document.querySelector('slicc-app').screen === 'phone');
  await b.evaluate(() => document.querySelector('slicc-app').show('chat'));
  const settled = () =>
    !document.querySelector('slicc-app').dock.api.panels.some((panel) => panel.id === 'updates');
  await a.until(settled);
  await b.until(settled);
  const check = async (page, sum) => {
    await page.send('Page.bringToFront');
    const [x, y] = sum.split('+').map(Number);
    const mark = `size-${x + y}`;
    await run(page, `echo "size-$((${x}+${y})):$(stty size):end"`);
    await shows(page, `${mark}:`);
    const text = await screen(page);
    const reported = text.match(new RegExp(`${mark}:(\\d+ \\d+):end`))?.[1];
    assert.equal(reported, await size(page), text);
    return reported;
  };
  const wide = await check(a, '1+1');
  await b.evaluate(() => document.querySelector('slicc-app').show('terminal'));
  await new Promise((resolve) => setTimeout(resolve, 500));
  const narrow = await check(b, '1+2');
  assert.notEqual(narrow, wide);
  assert.equal(await check(a, '2+2'), wide);
  assert.deepEqual(a.errors, []);
  assert.deepEqual(b.errors, []);
});
