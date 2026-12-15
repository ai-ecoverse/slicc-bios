import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { MARKER, NO_HOST } from '../../src/seed/frames.js';
import { boot, ready } from './bios.mjs';
import { launch } from './chrome.mjs';
import { model, startHub } from './fake-hub.mjs';
import {
  attached,
  fakeExtension,
  framebusters,
  framedPages,
  mountSprinkle,
  NONE_COOKIE,
  openFrame,
  SIGNED_IN,
  signIn,
} from './page-frames.mjs';

const owners = await launch({ tools: false });
const followers = await launch({ tools: false });
const pages = await framedPages();
after(async () => {
  await pages.close();
  await Promise.all([owners.close(), followers.close()]);
});

const follow = (page) =>
  page.evaluate(() => document.querySelector('slicc-app').model.follow?.state() ?? null);

async function lead(t, hub) {
  const owner = await owners.page(t);
  await boot(owner);
  await owner.evaluate((url) => {
    localStorage.setItem('slicc-os.tray-hub', url);
  }, hub.url);
  await owner.reload();
  await ready(owner);
  await owner.until(
    () => document.querySelector('slicc-app').model.network.status().links?.joinUrl
  );
  return owner;
}

const dialog = () => {
  const deep = (root) => {
    const found = root.querySelector('slicc-confirm');
    if (found) return found;
    for (const element of root.querySelectorAll('*')) {
      const inner = element.shadowRoot && deep(element.shadowRoot);
      if (inner) return inner;
    }
    return null;
  };
  return deep(document)?.shadowRoot?.querySelector('dialog[open]') ?? null;
};

async function join(t, joinUrl) {
  const page = await followers.page(t);
  await page.goto(`/#follow=${encodeURIComponent(joinUrl)}`);
  await page.until(
    () => location.pathname === '/os/' && document.documentElement.dataset.follow === 'on'
  );
  await page.until(new Function(`return !!(${dialog})()`));
  await page.evaluate(
    new Function(
      `[...(${dialog})().getRootNode().host.shadowRoot.querySelectorAll('swc-button')].find((b) => b.textContent.trim() === 'Follow').click()`
    )
  );
  await page.until(
    () => document.querySelector('slicc-app').model.follow.state().link === 'connected'
  );
  return page;
}

const directOpen = (page, url) =>
  page.evaluate(async (url) => {
    const port = document.querySelector('slicc-app').model.sprinkles;
    try {
      return await port.frameOpen('review', {
        frame: 'frame-direct',
        url,
        name: `slicc-framebuster-${crypto.randomUUID()}`,
      });
    } catch (error) {
      return { name: error.name, code: error.code, message: error.message };
    } finally {
      port.frameClose('review', 'frame-direct');
    }
  }, url);

test('a seven that follows another over a link gives its sprinkles slicc.frame: with slicc-extension a follower with Control frames a page signed in, a watch-only one is refused, and without the extension it gets the typed no-host error, since the slicc CLI links only to its own seven', async (t) => {
  const hub = await startHub();
  t.after(() => hub.close());
  const owner = await lead(t, hub);
  const { joinUrl } = await model(owner, (network) => network.status().links);
  const page = await join(t, joinUrl);
  assert.equal(
    await page.evaluate(
      () => typeof document.querySelector('slicc-app').model.sprinkles?.frameOpen
    ),
    'function'
  );
  assert.deepEqual(await directOpen(page, pages.isolated('direct')), {
    name: 'FrameUnsupportedError',
    code: 'ENOTSUP',
    message: NO_HOST,
  });

  await owner.until(() =>
    document
      .querySelector('slicc-app')
      .model.network.status()
      .links.devices.some((d) => d.kind === 'seven' && d.state === 'connected')
  );
  const [device] = await model(owner, (network) =>
    network.status().links.devices.filter((d) => d.kind === 'seven')
  );
  await model(owner, (network, id) => network.setAccess(id, 'view', true), device.id);
  await page.until(() => document.querySelector('slicc-app').model.follow.state().access.view);
  assert.deepEqual((await follow(page)).access, { view: true, control: false, terminal: false });
  await signIn(page, pages.signInUrl);
  await page.evaluate(fakeExtension, '7.19.1');
  const session = await attached(t, followers.cdp, page);
  const run = await mountSprinkle(page);
  assert.deepEqual(await run(openFrame(pages.isolated('watch-only'))), { error: 'read-only' });
  assert.equal(pages.loads('watch-only'), 0);

  await model(owner, (network, id) => network.setAccess(id, 'control', true), device.id);
  await page.until(() => document.querySelector('slicc-app').model.follow.state().access.control);
  await run.ready();
  const url = pages.isolated('follower');
  const before = pages.sent('follower').length;
  const receipt = { received: false };
  const opened = await run(openFrame(url), receipt).catch((error) => {
    t.diagnostic(
      `follower open: the fixture server recorded ${pages.sent('follower').length - before} page requests for this case during the call`
    );
    t.diagnostic(
      `follower open: the sprinkle acknowledged this call before its deadline: ${receipt.received}`
    );
    throw error;
  });
  assert.match(String(opened), /^frame-/);
  const [load] = await pages.reported('follower', 'load');
  assert.deepEqual(
    { who: load.who, cookies: load.cookies },
    { who: SIGNED_IN, cookies: [NONE_COOKIE] }
  );
  const [frame, ...others] = await framebusters(session);
  assert.deepEqual(others, []);
  const [registered] = await page.evaluate(() =>
    globalThis.fakeFrames.map(({ url, options, src }) => ({ url, options, src }))
  );
  assert.deepEqual(registered.options, { scope: 'tab' });
  assert.deepEqual(
    { src: frame.src, credentialless: frame.credentialless, marker: frame[MARKER] },
    { src: registered.src, credentialless: undefined, marker: '' }
  );
  const answer = await directOpen(page, url);
  assert.deepEqual(answer, {
    src: await page.evaluate(() => globalThis.fakeFrames.at(-1).src),
  });
  assert.notEqual(answer.src, registered.src);

  await page.evaluate(() => delete globalThis.sliccExtension);
  assert.deepEqual(await run(openFrame(pages.isolated('no-extension'))), { error: NO_HOST });
  assert.equal(pages.loads('no-extension'), 0);
  await owner.evaluate(() => {
    localStorage.removeItem('slicc-os.tray-hub');
  });
});
