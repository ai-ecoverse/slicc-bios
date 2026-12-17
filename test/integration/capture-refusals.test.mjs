import assert from 'node:assert/strict';
import { test } from 'node:test';
import { boot, run, shows } from './bios.mjs';
import { freshChrome, helpers, TITLE, target } from './capture-fixture.mjs';

const standIn = `
  window.fakeCaptures = [];
  const make = (mode) => {
    const track = new EventTarget();
    let handle = null;
    track.kind = 'video';
    track.readyState = 'live';
    track.stop = () => {
      track.readyState = 'ended';
      window.fakeCaptures.push(mode + ':stopped');
    };
    track.getCaptureHandle = () => handle;
    track.getSettings = () => (mode === 'unknown' ? {} : { displaySurface: 'browser' });
    const stream = { getVideoTracks: () => [track], getTracks: () => [track] };
    if (mode === 'flip')
      setTimeout(() => {
        handle = { handle: 'slicc-seven', origin: location.origin };
        track.dispatchEvent(new Event('capturehandlechange'));
        handle = { handle: 'ordinary', origin: 'https://example.test' };
        window.fakeCaptures.push('flip:flipped');
      }, 200);
    return stream;
  };
  Object.defineProperty(navigator.mediaDevices, 'getDisplayMedia', {
    configurable: true,
    value: async () => make(window.fakeMode),
  });
`;

test('a capture that lands on a vault tab is refused, and seven’s own tab is never offered', async (t) => {
  const page = await freshChrome(t);
  await page.send('Page.addScriptToEvaluateOnNewDocument', { source: helpers });
  await boot(page);
  const close = await target(
    `<script>navigator.mediaDevices.setCaptureHandleConfig({ handle: 'slicc-vault', exposeOrigin: true, permittedOrigins: ['*'] });</script>`
  );
  await run(
    page,
    `printf '%s\\n' '{"kind":"capture.screen","type":"image/png"}' | cat > /dev/embedder; echo "vault $?"`
  );
  await shows(page, "SLICC doesn't capture its own pages or the vault");
  await shows(page, 'vault 1');
  await close();

  await page.evaluate((title) => {
    document.title = title;
  }, TITLE);
  await run(
    page,
    'timeout 60 sh -c \'screencapture -x /tmp/self.png\'; echo "self $?"; ls /tmp/self.png'
  );
  await shows(page, 'No such file or directory', 90000);
  const text = await page.evaluate(() => {
    const { dock } = document.querySelector('slicc-app');
    const id = dock.api.panels
      .map((panel) => panel.id)
      .findLast((id) => id.startsWith('terminal:'));
    return dock.content(id).screen.textContent;
  });
  assert.match(text, /self [1-9]/);
  assert.deepEqual(page.errors, []);
});

test('a tab that sets no capture handle is refused, since seven can’t tell it isn’t its own or the vault', async (t) => {
  const page = await freshChrome(t);
  await page.send('Page.addScriptToEvaluateOnNewDocument', { source: helpers });
  await boot(page);
  const close = await target('');
  await run(
    page,
    `printf '%s\\n' '{"kind":"capture.screen","type":"image/png"}' | cat > /dev/embedder; echo "bare $?"`
  );
  await shows(page, "SLICC can't tell this tab isn't its own or the vault's");
  await shows(page, 'bare 1');
  await close();
  assert.deepEqual(page.errors, []);
});

test('through a stand-in picker: a handle that is seven’s for a moment while seven waits is refused, and so is a surface that isn’t a window or screen', async (t) => {
  const page = await freshChrome(t);
  await page.send('Page.addScriptToEvaluateOnNewDocument', { source: helpers });
  await page.send('Page.addScriptToEvaluateOnNewDocument', { source: standIn });
  await boot(page);
  const ask = `printf '%s\\n' '{"kind":"capture.screen","type":"image/png"}' | cat > /dev/embedder`;

  await page.evaluate(() => {
    window.fakeMode = 'flip';
  });
  await run(page, `${ask}; echo "flip $?"`);
  await shows(page, "SLICC doesn't capture its own pages or the vault");
  await shows(page, 'flip 1');
  assert.deepEqual(await page.evaluate(() => window.fakeCaptures), [
    'flip:stopped',
    'flip:flipped',
  ]);

  await page.evaluate(() => {
    window.fakeMode = 'unknown';
    window.fakeCaptures.length = 0;
  });
  await run(page, `${ask}; echo "unknown $?"`);
  await shows(page, "SLICC can't tell this tab isn't its own or the vault's");
  await shows(page, 'unknown 1');
  assert.deepEqual(await page.evaluate(() => window.fakeCaptures), ['unknown:stopped']);
  assert.deepEqual(page.errors, []);
});
