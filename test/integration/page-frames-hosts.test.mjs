import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  BAD_PAGE,
  MARKER,
  NO_HOST,
  OLD_CLI,
  OLD_EXTENSION,
  PROTECTED_PAGE,
} from '../../src/seed/frames.js';
import { boot } from './bios.mjs';
import {
  attached,
  closeFrame,
  fakeExtension,
  framebusters,
  mountSprinkle,
  openFrame,
  plainFrame,
  SIGNED_OUT,
  signIn,
} from './page-frames.mjs';
import { chrome, liftLikeTheCli, linkCli, pages } from './page-frames-fixture.mjs';

test('without a host that lifts framing headers, frameOpen rejects with a typed error that names the update, and protected or malformed pages are refused', async (t) => {
  const page = await chrome.page(t);
  await boot(page);
  const session = await attached(t, chrome.cdp, page);
  const run = await mountSprinkle(page);
  assert.deepEqual(await run(openFrame(pages.refuses('none'))), { error: NO_HOST });
  const direct = await page.evaluate(async (url) => {
    const port = document.querySelector('slicc-app').model.sprinkles;
    try {
      await port.frameOpen('review', {
        frame: 'frame-direct',
        url,
        name: `slicc-framebuster-${crypto.randomUUID()}`,
      });
      return 'opened';
    } catch (error) {
      return { name: error.name, code: error.code, message: error.message };
    }
  }, pages.refuses('direct'));
  assert.deepEqual(direct, { name: 'FrameUnsupportedError', code: 'ENOTSUP', message: NO_HOST });

  await page.evaluate(() => {
    Object.defineProperty(globalThis, 'sliccExtension', {
      configurable: true,
      writable: true,
      value: Object.freeze({ version: '7.17.10' }),
    });
  });
  assert.deepEqual(await run(openFrame(pages.refuses('old-extension'))), {
    error: OLD_EXTENSION,
  });
  await page.evaluate(() => delete globalThis.sliccExtension);

  await linkCli(page, ['net', 'http']);
  assert.deepEqual(await run(openFrame(pages.refuses('old-cli'))), { error: OLD_CLI });
  assert.deepEqual(await run(openFrame('https://www.sliccy.ai/')), { error: PROTECTED_PAGE });
  assert.deepEqual(await run(openFrame('https://vault.sliccy.ai/')), { error: PROTECTED_PAGE });
  const malformed = await page.evaluate(async () => {
    const port = document.querySelector('slicc-app').model.sprinkles;
    try {
      await port.frameOpen('review', {
        frame: 'f',
        url: 'ftp://files.example/',
        name: 'slicc-framebuster-x',
      });
      return 'opened';
    } catch (error) {
      return error.message;
    }
  });
  assert.equal(malformed, BAD_PAGE);
  assert.deepEqual(await framebusters(session), []);
  for (const name of ['none', 'direct', 'old-extension', 'old-cli'])
    assert.equal(pages.loads(name), 0, name);
});

test("older hosts, without seven's isolation headers: frameOpen asks for a credentialless frame, so a page that refuses framing still loads, signed out", async (t) => {
  const page = await chrome.page(t);
  await boot(page);
  await signIn(page, pages.signInUrl);
  const session = await attached(t, chrome.cdp, page);
  const lifted = await liftLikeTheCli(t, page, { isolation: false });
  await linkCli(page, ['net', 'framebuster'], '1.90.6');
  const run = await mountSprinkle(page);
  const id = await run(openFrame(pages.refuses('older-cli')));
  const [load] = await pages.reported('older-cli', 'load');
  assert.deepEqual({ who: load.who, cookies: load.cookies }, { who: SIGNED_OUT, cookies: [] });
  assert.deepEqual(pages.sent('older-cli'), [[]]);
  const [frame, ...others] = await framebusters(session);
  assert.deepEqual(others, []);
  assert.deepEqual(
    { marker: frame[MARKER], credentialless: frame.credentialless },
    { marker: '', credentialless: '' }
  );
  await page.evaluate(plainFrame, pages.refuses('coep'), { credentialless: false, marked: true });
  assert.equal(
    pages.loads('coep'),
    0,
    "an older CLI lifts only the framing headers, so seven's COEP refuses a plain frame"
  );
  assert.deepEqual(
    lifted.filter((name) => name !== 'coep'),
    ['older-cli']
  );
  await run(closeFrame(id));
  assert.deepEqual(await framebusters(session), []);

  await page.evaluate(fakeExtension, '7.19.0');
  const url = pages.plain('older-extension');
  await run(openFrame(url));
  const [older] = await pages.reported('older-extension', 'load');
  assert.deepEqual({ who: older.who, cookies: older.cookies }, { who: SIGNED_OUT, cookies: [] });
  const [registered] = await framebusters(session);
  const [opened] = await page.evaluate(() => globalThis.fakeFrames.map(({ src }) => src));
  assert.deepEqual(
    { src: registered.src, credentialless: registered.credentialless },
    { src: opened, credentialless: '' }
  );
});
