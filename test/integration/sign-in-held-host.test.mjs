import assert from 'node:assert/strict';
import { test } from 'node:test';
import { boot } from './bios.mjs';
import {
  chrome,
  close,
  debugSignIn,
  devtools,
  ended,
  fakeExtension,
  guarded,
  idp,
  MARK,
  navigate,
  ordinary,
  startSignIn,
  tabWhere,
  UNHELD,
  unreachable,
} from './sign-in-held-fixture.mjs';

test('with no browser host at the start, a host that connects in the middle of a sign-in never sees the sign-in tab', {
  timeout: 5 * 60 * 1000,
}, async (t) => {
  const page = await chrome.page(t);
  await page.init(debugSignIn);
  await boot(page);
  const before = new Set((await devtools('/json/list')).map((tab) => tab.id));
  await startSignIn(page);
  const popup = await tabWhere(
    (tab) => !before.has(tab.id) && tab.url.startsWith('https://ims-na1.adobelogin.com/landing')
  );
  t.after(() => close([popup]));
  assert.equal(await page.evaluate(() => window.signInAnswer), null);
  const extension = await fakeExtension(page);
  t.after(extension.close);
  await extension.install();
  const agent = await guarded(page, 'extension', 'midway');
  t.after(() => agent.close().catch(() => {}));
  await agent.send('Target.setDiscoverTargets', { discover: true });
  await unreachable(agent, { 'the sign-in tab': popup });
  await navigate(popup, ordinary(`/midway#access_token=${MARK}-midway`));
  await unreachable(agent, { 'the sign-in tab': popup });
  assert.deepEqual(page.errors, []);
});

test('with a browser host connected, a none answer to the hold does not send the sign-in to the IdP', {
  timeout: 5 * 60 * 1000,
}, async (t) => {
  const page = await chrome.page(t);
  const extension = await fakeExtension(page);
  t.after(extension.close);
  await page.init(debugSignIn);
  await boot(page);
  await page.evaluate(() => {
    const post = BroadcastChannel.prototype.postMessage;
    BroadcastChannel.prototype.postMessage = function (data) {
      if (data?.type !== 'hold') return post.call(this, data);
      const answer = new MessageEvent('message', { data: { type: 'none', marker: data.marker } });
      queueMicrotask(() => this.dispatchEvent(answer));
    };
  });
  const asked = idp.authorized;
  await startSignIn(page);
  assert.equal(await ended(page), UNHELD);
  assert.equal(idp.authorized, asked, 'the IdP was asked');
  assert.deepEqual(page.errors, []);
});
