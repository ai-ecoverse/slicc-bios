import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LICK, MARKER, NO_HOST } from '../../src/seed/frames.js';
import { boot } from './bios.mjs';
import {
  attached,
  closeFrame,
  fakeExtension,
  framebusters,
  LAX_COOKIE,
  mountSprinkle,
  NONE_COOKIE,
  openFrame,
  pin,
  plainFrame,
  SIGNED_IN,
  signIn,
  sprinkleSays,
} from './page-frames.mjs';
import { chrome, liftLikeTheCli, linkCli, pages, SEVEN } from './page-frames-fixture.mjs';

test('slicc CLI 1.90.7 mode: a sprinkle frames a page that refuses framing, signed in, only its registered frame is marked for the CLI, the page reaches SLICC only with annotations, and close or the CLI link dropping drops the mark', async (t) => {
  const page = await chrome.page(t);
  await boot(page);
  await signIn(page, pages.signInUrl);
  const session = await attached(t, chrome.cdp, page);
  const lifted = await liftLikeTheCli(t, page, { isolation: true });
  await session.send('Page.enable');
  const { frameTree } = await session.send('Page.getFrameTree');
  const navigations = [];
  const stopNavigations = chrome.cdp.on(({ method, params, sessionId }) => {
    if (sessionId !== session.id || params?.frameId !== frameTree.frame.id) return;
    if (method === 'Page.frameRequestedNavigation' || method === 'Page.frameStartedNavigating')
      navigations.push(params.url);
  });
  t.after(() => stopNavigations());
  await linkCli(page, ['net', 'framebuster']);
  const run = await mountSprinkle(page);
  await page.evaluate((origin) => {
    globalThis.sevenMarker = 'still here';
    globalThis.heardBySeven = [];
    const record = (phase) => (event) => {
      if (event.origin !== origin) return;
      globalThis.heardBySeven.push(`${phase} ${String(event.data?.type ?? typeof event.data)}`);
    };
    addEventListener('message', record('capture'), true);
    addEventListener('message', record('bubble'));
  }, pages.origin);
  const tabs = async () =>
    (await chrome.cdp.send('Target.getTargets')).targetInfos.filter((info) => info.type === 'page')
      .length;
  const before = await tabs();

  const sent = [pin('a1', 'The time is wrong')];
  const url = pages.refuses('framed', { attack: JSON.stringify(sent), seven: SEVEN });
  const id = await run(openFrame(url));
  assert.match(String(id), /^frame-/);
  const [load] = await pages.reported('framed', 'load');
  const sevenFrames = await page.evaluate(() => window.frames.length);
  assert.deepEqual(load, {
    kind: 'load',
    origin: pages.origin,
    who: SIGNED_IN,
    cookies: [NONE_COOKIE],
    frames: sevenFrames,
    parentDocument: { error: 'SecurityError' },
    topDocument: { error: 'SecurityError' },
  });
  await t.test(
    'a SameSite=None; Secure cookie reaches the framed page, which renders signed in',
    () => {
      assert.equal(load.who, SIGNED_IN);
      assert.ok(pages.sent('framed')[0].includes(NONE_COOKIE));
    }
  );
  await t.test(
    'a SameSite=Lax cookie is not sent to the cross-site frame, to the server or to its script',
    () => {
      assert.deepEqual(pages.sent('framed'), [[NONE_COOKIE]]);
      assert.ok(!load.cookies.includes(LAX_COOKIE));
    }
  );
  assert.deepEqual(lifted, ['framed']);
  const [frame, ...others] = await framebusters(session);
  assert.deepEqual(others, []);
  assert.equal(frame[MARKER], '');
  assert.equal(frame.credentialless, undefined);
  assert.equal(frame.sandbox, 'allow-scripts allow-same-origin allow-forms');
  assert.equal(frame.src, url);

  await sprinkleSays(page, 'return got.length', (value) => value === 1);
  const [attack] = await pages.reported('framed', 'attack');
  assert.deepEqual(await run('return { got, shut, strangers };'), {
    got: [{ frame: id, annotations: sent }],
    shut: [],
    strangers: [],
  });
  assert.deepEqual(await page.evaluate(() => globalThis.heardBySeven), []);
  assert.deepEqual(await page.evaluate(() => globalThis.frameLicks), []);
  assert.deepEqual(
    { popup: attack.popup, frames: attack.frames },
    { popup: { value: true }, frames: sevenFrames }
  );
  assert.deepEqual(
    await page.evaluate(() => ({ path: location.pathname, marker: globalThis.sevenMarker })),
    { path: '/os/', marker: 'still here' }
  );
  assert.deepEqual(navigations, [], `the page asked to navigate seven: ${JSON.stringify(attack)}`);
  assert.equal(await tabs(), before);

  await page.evaluate(plainFrame, pages.refuses('plain'));
  await page.evaluate(plainFrame, pages.plain('control'));
  assert.deepEqual(
    { plain: pages.loads('plain'), control: pages.loads('control') },
    { plain: 0, control: 1 },
    "an unmarked frame keeps the page's refusal"
  );
  assert.deepEqual(pages.sent('control'), [[]], 'a credentialless frame sends no cookie');
  assert.ok(!lifted.includes('plain'), `lifted ${JSON.stringify(lifted)}`);

  await run(closeFrame(id));
  assert.deepEqual(await framebusters(session), []);
  assert.match(String(await run(openFrame(pages.refuses('again')))), /^frame-/);
  await pages.reported('again', 'load');
  assert.equal((await framebusters(session))[0]?.[MARKER], '');
  await page.evaluate(() => globalThis.review.remove());
  assert.deepEqual(await framebusters(session), []);

  const dropped = await mountSprinkle(page);
  const kept = await dropped(openFrame(pages.refuses('dropped')));
  await pages.reported('dropped', 'load');
  assert.equal((await framebusters(session))[0]?.[MARKER], '');
  await page.evaluate(() => globalThis.fakeCliPeer.close());
  await sprinkleSays(page, 'return shut', (value) => value?.length === 1);
  assert.deepEqual(await dropped('return shut;'), [kept]);
  assert.deepEqual(await framebusters(session), []);
  assert.deepEqual(await dropped(openFrame(pages.refuses('unlinked'))), { error: NO_HOST });
  assert.equal(pages.loads('unlinked'), 0);

  const other = await page.tab();
  await boot(other);
  const elsewhere = await mountSprinkle(other);
  assert.deepEqual(await elsewhere(openFrame(pages.refuses('elsewhere'))), { error: NO_HOST });
  assert.equal(pages.loads('elsewhere'), 0);
  assert.deepEqual(lifted, ['framed', 'again', 'dropped']);
});

test("slicc-extension 7.19.1 mode: the registered frame loads the extension's marked src as a plain, signed-in frame, each annotation batch becomes one lick and reaches the sprinkle, and close or a lost rule releases the registration", async (t) => {
  const page = await chrome.page(t);
  await boot(page);
  await signIn(page, pages.signInUrl);
  const session = await attached(t, chrome.cdp, page);
  await page.evaluate(fakeExtension, '7.19.1');
  const run = await mountSprinkle(page);
  const url = pages.isolated('extension');
  const id = await run(openFrame(url));
  const [load] = await pages.reported('extension', 'load');
  assert.deepEqual(
    { who: load.who, cookies: load.cookies },
    { who: SIGNED_IN, cookies: [NONE_COOKIE] }
  );
  const [registered] = await page.evaluate(() =>
    globalThis.fakeFrames.map(({ url, options, src, closes }) => ({ url, options, src, closes }))
  );
  assert.deepEqual(
    { url: registered.url, options: registered.options, closes: registered.closes },
    { url, options: { scope: 'tab' }, closes: 0 }
  );
  assert.match(registered.src, /#:~:slicc-framebuster=[0-9a-f-]{36}$/);
  const [frame, ...others] = await framebusters(session);
  assert.deepEqual(others, []);
  assert.equal(frame.src, registered.src);
  assert.equal(frame.credentialless, undefined);
  assert.equal(frame[MARKER], '');

  const good = pin('e1', 'Wrong harbour');
  const documents = [{ url, origin: pages.origin }];
  await page.evaluate(
    (batch) => {
      globalThis.fakeFrames[0].emit({ kind: 'mode', active: true });
      globalThis.fakeFrames[0].emit(batch);
    },
    { kind: 'batch', documents, annotations: [good, { id: 'no-kind' }, 'text'] }
  );
  await sprinkleSays(page, 'return got.length', (value) => value === 1);
  assert.deepEqual(await run('return got;'), [{ frame: id, annotations: [good] }]);
  assert.deepEqual(await page.evaluate(() => globalThis.frameLicks), [
    {
      id: 'review',
      payload: { action: LICK, data: { frame: id, url, documents, annotations: [good] } },
    },
  ]);

  await run(closeFrame(id));
  await page.until(() => globalThis.fakeFrames[0].closes === 1);
  assert.equal(await page.evaluate(() => globalThis.fakeFrames[0].listening()), 0);
  await page.evaluate((batch) => globalThis.fakeFrames[0].emit(batch), {
    kind: 'batch',
    documents,
    annotations: [good],
  });
  assert.equal((await page.evaluate(() => globalThis.frameLicks)).length, 1);
  assert.deepEqual(await framebusters(session), []);

  const lost = await run(openFrame(pages.isolated('lost')));
  await pages.reported('lost', 'load');
  await page.evaluate(() => globalThis.fakeFrames[1].end());
  await sprinkleSays(page, 'return shut', (value) => value?.length === 1);
  assert.deepEqual(await run('return shut;'), [lost]);
  assert.deepEqual(await framebusters(session), []);
  assert.equal(await page.evaluate(() => globalThis.fakeFrames[1].closes), 1);
});
