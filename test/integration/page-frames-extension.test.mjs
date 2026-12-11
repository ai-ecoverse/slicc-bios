import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { MARKER } from '../../src/seed/frames.js';
import { prompt, ready } from './bios.mjs';
import {
  attached,
  closeFrame,
  framebusters,
  framedPages,
  mountSprinkle,
  openFrame,
  plainFrame,
} from './page-frames.mjs';
import { FRAMEBUSTER_EXTENSION, realExtension, SEVEN } from './real-extension.mjs';

const real = await realExtension({ extension: FRAMEBUSTER_EXTENSION, tools: false });
const pages = await framedPages();
after(async () => {
  await pages.close();
  await real.close();
});

async function seven(tab) {
  await tab.goto(SEVEN);
  await ready(tab, [prompt], { tools: false });
  assert.deepEqual(
    await tab.evaluate(() => ({
      transport: document.documentElement.dataset.transport,
      version: globalThis.sliccExtension?.version,
      framebuster: typeof globalThis.sliccExtension?.framebuster?.open,
    })),
    { transport: 'extension', version: FRAMEBUSTER_EXTENSION.version, framebuster: 'function' }
  );
}

async function refusedAfterClose(tab, src, name, ms = 30000) {
  const deadline = Date.now() + ms;
  let tries = 0;
  for (;;) {
    const before = pages.loads(name);
    await tab.evaluate(plainFrame, src);
    tries += 1;
    if (pages.loads(name) === before) return tries;
    if (Date.now() > deadline)
      throw new Error(
        `${src} still loaded in seven's tab ${tries} times over ${ms} ms after the frame closed`
      );
  }
}

test(`slicc-extension ${FRAMEBUSTER_EXTENSION.version}: the extension lifts X-Frame-Options and frame-ancestors only for the frame seven registered, in its own tab, until the frame closes`, {
  timeout: 10 * 60 * 1000,
}, async (t) => {
  const page = await real.page(t);
  await seven(page);
  const session = await attached(t, real.cdp, page);
  const run = await mountSprinkle(page);
  const url = pages.refuses('real');
  const id = await run(openFrame(url));
  assert.match(String(id), /^frame-/);
  const [load] = await pages.reported('real', 'load');
  assert.equal(load.origin, pages.origin);
  assert.deepEqual(load.topDocument, { error: 'SecurityError' });
  const [frame, ...others] = await framebusters(session);
  assert.deepEqual(others, []);
  assert.match(frame.src, /#:~:slicc-framebuster=[0-9a-f-]{36}$/);
  assert.equal(frame.src.split('#')[0], url);
  assert.equal(frame.credentialless, '');
  assert.equal(frame[MARKER], undefined);

  await page.evaluate(plainFrame, pages.refuses('unregistered'));
  await page.evaluate(plainFrame, pages.plain('control'));
  assert.deepEqual(
    { unregistered: pages.loads('unregistered'), control: pages.loads('control') },
    { unregistered: 0, control: 1 },
    "a frame seven didn't register keeps the page's refusal"
  );

  await page.evaluate(plainFrame, frame.src);
  assert.equal(
    pages.loads('real'),
    2,
    'the registered src lifts framing in seven’s tab while open'
  );
  const other = await page.tab();
  await seven(other);
  await other.evaluate(plainFrame, frame.src);
  assert.equal(pages.loads('real'), 2, "the registered src doesn't lift framing in another tab");

  await run(closeFrame(id));
  assert.deepEqual(await framebusters(session), []);
  const tries = await refusedAfterClose(page, frame.src, 'real');
  t.diagnostic(`the closed frame's src was refused on try ${tries}`);
  await page.evaluate(plainFrame, pages.plain('after'));
  assert.equal(pages.loads('after'), 1);
});
