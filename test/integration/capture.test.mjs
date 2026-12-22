import assert from 'node:assert/strict';
import { test } from 'node:test';
import { boot, run, screen, shows } from './bios.mjs';
import { freshChrome, helpers, NAMED, press, TITLE, target } from './capture-fixture.mjs';

const PNG = '89 50 4e 47';

const magic = (file) => `od -An -tx1 -N4 ${file} | tr -s ' ' | sed 's/^ //'`;

const shoot = (name) =>
  `screencapture -x /tmp/${name}.png; echo "${name} $? $(${magic(`/tmp/${name}.png`)})"; echo "${name}" ended`;

const shares = `
  window.shares = [];
  if (navigator.mediaDevices) {
    const display = navigator.mediaDevices.getDisplayMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getDisplayMedia = async (...args) => {
      const stream = await display(...args);
      window.shares.push(stream.getVideoTracks()[0]);
      return stream;
    };
  }
`;

const said = async (page) => (await screen(page)).replace(/\s+/g, ' ').trim();

async function waited(page, promise) {
  return promise.catch(async (error) => {
    const text = await said(page).catch(() => 'nothing readable');
    throw new Error(`${error.message}\nthe terminal ends with: ${text.slice(-400)}`);
  });
}

async function finished(page, name, ...lines) {
  await waited(page, shows(page, `${name} ended`));
  const text = await said(page);
  for (const line of lines)
    assert.ok(text.includes(line), `no "${line}", the terminal ends with: ${text.slice(-400)}`);
}

const captured = (page, name) => finished(page, name, `${name} 0 ${PNG}`);

test('screencapture through /dev/embedder: typed it captures the picked tab, delayed it asks first, Cancel refuses, and -c copies the PNG', async (t) => {
  const page = await freshChrome(t);
  await page.send('Page.addScriptToEvaluateOnNewDocument', { source: helpers });
  await boot(page);
  const close = await target();

  await run(page, shoot('typed'));
  await captured(page, 'typed');
  assert.equal(await page.evaluate(() => window.findConfirm()), null);

  await run(page, `sleep 8; ${shoot('late')}`);
  await page.until(() => !!window.findConfirm(), undefined);
  assert.match(
    await page.evaluate(() => window.findConfirm().shadowRoot.textContent),
    /Capture the screen\?.*A program asks SLICC to capture your screen\. You pick what to share next\./s
  );
  await page.screenshot(new URL('capture-prompt-light.png', page.dir));
  await page.evaluate(() => {
    const app = document.querySelector('slicc-app');
    if (app.color !== 'dark') app.toggleColor();
  });
  await page.screenshot(new URL('capture-prompt-dark.png', page.dir));
  await page.evaluate(() => document.querySelector('slicc-app').toggleColor());
  await page.send('Emulation.setDeviceMetricsOverride', {
    width: 420,
    height: 800,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await page.until(() => document.querySelector('slicc-app').screen === 'phone');
  await page.until(() => document.documentElement.clientWidth === 420);
  await page.screenshot(new URL('capture-prompt-420.png', page.dir));
  await page.send('Emulation.clearDeviceMetricsOverride');
  await page.until(() => document.querySelector('slicc-app').screen === 'desktop');
  await press(page, 'action');
  await captured(page, 'late');

  await run(page, `sleep 8; screencapture -x /tmp/no.png; echo "no $?"; ls /tmp/no.png`);
  await page.until(() => !!window.findConfirm(), undefined);
  await press(page, 'cancel');
  await shows(page, 'no 1');
  await shows(page, 'No such file or directory');

  await run(page, 'sleep 12; screencapture -c; echo "clip $?"; echo "clip" ended');
  await page.until(() => !!window.findConfirm(), undefined);
  await press(page, 'action');
  await finished(page, 'clip', 'KB to clipboard', 'clip 0');
  const copied = await page.evaluate(() => window.copied);
  assert.equal(copied.length, 1, JSON.stringify(copied));
  assert.equal(copied[0].type, 'image/png');
  assert.ok(copied[0].size > 100, JSON.stringify(copied));
  assert.deepEqual(copied[0].head, [0x89, 0x50, 0x4e, 0x47]);

  await run(
    page,
    `{ printf '%s\\n' '{"kind":"clipboard.write","type":"image/png"}'; head -c 17000000 /dev/zero; } | cat > /dev/embedder; echo "big $?"`
  );
  await shows(page, 'SLICC copies at most 16 MB to the clipboard');
  await shows(page, 'big 1');
  assert.equal((await page.evaluate(() => window.copied)).length, 1);

  await close();
  assert.deepEqual(page.errors, []);
});

test('a capture of an idle tab gets its picture while SLICC stays in the background', async (t) => {
  const page = await freshChrome(t);
  await page.send('Page.addScriptToEvaluateOnNewDocument', { source: `${helpers}${shares}` });
  await boot(page);
  const close = await target();
  for (const [index, name] of ['one', 'two', 'three', 'four', 'five'].entries()) {
    await run(page, shoot(name));
    const state = await waited(
      page,
      page.within(
        60000,
        (count) => window.shares[count]?.readyState === 'ended' && document.visibilityState,
        index
      )
    );
    assert.equal(state, 'hidden', `SLICC was in front when capture ${name} ended`);
    await captured(page, name);
  }
  await close();
  assert.deepEqual(page.errors, []);
});

test('a capture that lands on another of seven’s tabs is stopped and refused', async (t) => {
  const a = await freshChrome(t);
  await a.send('Page.addScriptToEvaluateOnNewDocument', { source: helpers });
  await boot(a);
  const b = await a.tab();
  await boot(b);
  await b.evaluate((title) => {
    document.title = title;
    new MutationObserver(() => {
      if (document.title !== title) document.title = title;
    }).observe(document.querySelector('title') ?? document.head, {
      childList: true,
      subtree: true,
      characterData: true,
    });
  }, TITLE);
  await a.send('Page.bringToFront');
  const seven = await a.evaluate(() => location.origin);
  const { result, exceptionDetails } = await a.send('Runtime.evaluate', {
    expression: `(async () => {
      const stream = await navigator.mediaDevices.getDisplayMedia({ video: true, selfBrowserSurface: 'exclude' });
      const [track] = stream.getVideoTracks();
      const started = Date.now();
      while (!track.getCaptureHandle() && Date.now() - started < 10000)
        await new Promise((resolve) => setTimeout(resolve, 50));
      const found = { handle: track.getCaptureHandle(), after: Date.now() - started, surface: track.getSettings().displaySurface };
      for (const each of stream.getTracks()) each.stop();
      return found;
    })()`,
    awaitPromise: true,
    returnByValue: true,
    userGesture: true,
  });
  assert.equal(exceptionDetails, undefined, exceptionDetails?.exception?.description);
  t.diagnostic(`seven's capture handle: ${JSON.stringify(result.value)}`);
  assert.deepEqual(result.value.handle, { handle: 'slicc-seven', origin: seven });
  await run(
    a,
    `printf '%s\\n' '{"kind":"capture.screen","type":"image/png"}' | cat > /dev/embedder; echo "own $?"`
  );
  await shows(a, "SLICC doesn't capture its own pages or the vault");
  await shows(a, 'own 1');
  assert.equal(await a.evaluate(() => window.findConfirm()), null);
  assert.deepEqual(a.errors, []);
});

test('a capture whose tab navigates to seven while it waits is stopped and refused, as soon as its handle goes', async (t) => {
  const page = await freshChrome(t);
  await page.send('Page.addScriptToEvaluateOnNewDocument', { source: helpers });
  await boot(page);
  const seven = await page.evaluate(() => location.origin);
  const close = await target(
    `${NAMED}<script>setTimeout(() => location.assign(${JSON.stringify(`${seven}/os/`)}), 8000)</script>`
  );
  await run(
    page,
    `printf '%s\\n' '{"kind":"capture.screen","type":"image/png","delay":45}' | cat > /dev/embedder; echo "nav $?"`
  );
  await shows(page, 'nav 1', 120000);
  const said = await page.evaluate(() => {
    const { dock } = document.querySelector('slicc-app');
    const id = dock.api.panels
      .map((panel) => panel.id)
      .findLast((id) => id.startsWith('terminal:'));
    return dock.content(id).screen.textContent;
  });
  assert.match(
    said.replace(/\s+/g, ' '),
    /\/dev\/embedder: (SLICC doesn't capture its own pages or the vault|SLICC can't tell this tab isn't its own or the vault's)/
  );
  assert.equal(await page.evaluate(() => window.findConfirm()), null);
  await close();
  assert.deepEqual(page.errors, []);
});
