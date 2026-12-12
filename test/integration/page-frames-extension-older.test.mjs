import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { MARKER } from '../../src/seed/frames.js';
import { prompt, ready } from './bios.mjs';
import {
  attached,
  framebusters,
  framedPages,
  mountSprinkle,
  openFrame,
  SIGNED_OUT,
  signIn,
} from './page-frames.mjs';
import { OLDER_FRAMEBUSTER_EXTENSION, realExtension, SEVEN } from './real-extension.mjs';

const real = await realExtension({ extension: OLDER_FRAMEBUSTER_EXTENSION, tools: false });
const pages = await framedPages();
after(async () => {
  await pages.close();
  await real.close();
});

test(`slicc-extension ${OLDER_FRAMEBUSTER_EXTENSION.version}, which lifts the framing headers but doesn't send seven's isolation headers: the registered frame is credentialless, so the page still loads, signed out`, {
  timeout: 10 * 60 * 1000,
}, async (t) => {
  const page = await real.page(t);
  await page.goto(SEVEN);
  await ready(page, [prompt], { tools: false });
  assert.equal(
    await page.evaluate(() => globalThis.sliccExtension?.version),
    OLDER_FRAMEBUSTER_EXTENSION.version
  );
  await signIn(page, pages.signInUrl);
  const session = await attached(t, real.cdp, page);
  const run = await mountSprinkle(page);
  const url = pages.refuses('older');
  assert.match(String(await run(openFrame(url))), /^frame-/);
  const [load] = await pages.reported('older', 'load');
  assert.deepEqual(
    { origin: load.origin, who: load.who, cookies: load.cookies },
    { origin: pages.origin, who: SIGNED_OUT, cookies: [] }
  );
  assert.deepEqual(pages.sent('older'), [[]]);
  const [frame, ...others] = await framebusters(session);
  assert.deepEqual(others, []);
  assert.equal(frame.src.split('#')[0], url);
  assert.deepEqual(
    { credentialless: frame.credentialless, marker: frame[MARKER] },
    { credentialless: '', marker: '' }
  );
});
