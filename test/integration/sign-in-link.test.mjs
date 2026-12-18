import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  CALLBACK_ONLY,
  chrome,
  diagnose,
  guarded,
  HELD_MARK,
  hits,
  listed,
  MARK,
  ORDINARY,
  ORDINARY_ORIGIN,
  onRoute,
  reach,
  sevenOverLink,
  unreachable,
  waitFor,
} from './sign-in-link-fixture.mjs';

const UNHELD =
  "SLICC couldn't keep the sign-in window out of reach of browser automation, so it didn't open the sign-in. Try again.";

async function rawTab(t, url) {
  const { targetId } = await chrome.cdp.send('Target.createTarget', { url, background: true });
  t.after(() => chrome.cdp.send('Target.closeTarget', { targetId }).catch(() => {}));
  await waitFor(url, async () =>
    (await listed()).some((tab) => tab.id === targetId && tab.url === url)
  );
  return targetId;
}

async function tabWhere(page, name, match) {
  return waitFor(name, async () => {
    const answer = await page.evaluate(() => window.signInAnswer);
    if (answer) throw new Error(`the sign-in ended before ${name}: ${answer}`);
    return (await listed()).find(match)?.id;
  });
}

async function navigate(targetId, url) {
  const { sessionId } = await chrome.cdp.send('Target.attachToTarget', { targetId, flatten: true });
  await chrome.cdp.send('Page.navigate', { url }, sessionId);
  await chrome.cdp.send('Target.detachFromTarget', { sessionId });
  await waitFor(url, async () =>
    (await listed()).some((tab) => tab.id === targetId && tab.url === url)
  );
}

function startSignIn(page) {
  return page.evaluate(() => {
    window.signInAnswer = null;
    void globalThis
      .sliccLogin('adobe', async () => ({ clientId: 'test-client', scopes: 'openid' }))
      .then(
        (token) => `resolved ${typeof token}`,
        (error) => error.message
      )
      .then((answer) => {
        window.signInAnswer = answer;
      });
  });
}

test('through a linked seven browser, a sign-in tab that names only seven’s callback is not listed, attached or read, though slicc-cli cuts the callback to its origin', {
  timeout: 5 * 60 * 1000,
}, async (t) => {
  const page = await sevenOverLink(t);
  const asked = hits.get('idp.test/ims/authorize/v2') ?? 0;
  const signIn = await rawTab(t, CALLBACK_ONLY);
  await waitFor('the sign-in page’s request at the fixture', () =>
    (hits.get('idp.test/ims/authorize/v2') ?? 0) > asked ? true : null
  ).catch(async (error) => {
    throw new Error(`${error.message}: ${await diagnose(page)}`);
  });
  const plain = await rawTab(t, ORDINARY);
  const agent = await guarded(page, 'callback-only');
  t.after(() => agent.close().catch(() => {}));
  await onRoute(agent, 'link');
  const seen = await reach(agent, signIn);
  const shown = `${JSON.stringify(seen)} ${await diagnose(page, agent)}`;
  assert.equal(seen.listed, false, `the sign-in tab is listed: ${shown}`);
  assert.match(seen.info, /^slicc: refused:/, shown);
  assert.match(seen.attach, /^slicc: refused:/, shown);
  assert.ok(!(await agent.seen()).includes(MARK), `the sign-in page reached the client: ${shown}`);
  const ordinary = await reach(agent, plain);
  assert.equal(ordinary.listed, true, JSON.stringify(ordinary));
  assert.equal(ordinary.read, 'plain /page plain', JSON.stringify(ordinary));
});

test('through only a linked seven browser, seven’s sign-in window and the IdP’s popup are held, and stay out of reach on an ordinary page', {
  timeout: 5 * 60 * 1000,
}, async (t) => {
  const page = await sevenOverLink(t);
  const plain = await rawTab(t, ORDINARY);
  const before = new Set((await listed()).map((tab) => tab.id));
  await startSignIn(page);
  const popup = await tabWhere(
    page,
    'the sign-in window at the IdP',
    (tab) => !before.has(tab.id) && tab.url.startsWith('https://ims-na1.adobelogin.com/landing')
  );
  const child = await tabWhere(page, 'the IdP’s popup', (tab) =>
    tab.url.startsWith('https://ims-na1.adobelogin.com/idp-child')
  );
  t.after(() =>
    Promise.all(
      [popup, child].map((targetId) =>
        chrome.cdp.send('Target.closeTarget', { targetId }).catch(() => {})
      )
    )
  );
  assert.equal(await page.evaluate(() => window.signInAnswer), null);
  const agent = await guarded(page, 'held-link');
  t.after(() => agent.close().catch(() => {}));
  await onRoute(agent, 'link');
  await unreachable(agent, { 'the sign-in window': popup, 'the IdP’s popup': child }, page);
  await navigate(popup, `${ORDINARY_ORIGIN}/held-elsewhere#access_token=${HELD_MARK}-elsewhere`);
  await navigate(child, `${ORDINARY_ORIGIN}/held-child#access_token=${HELD_MARK}-child-elsewhere`);
  const late = await guarded(page, 'held-link-late');
  t.after(() => late.close().catch(() => {}));
  for (const each of [agent, late])
    await unreachable(
      each,
      {
        'the sign-in window on an ordinary page': popup,
        'the IdP’s popup on an ordinary page': child,
      },
      page
    );
  const ordinary = await reach(late, plain);
  assert.equal(ordinary.read, 'plain /page plain', JSON.stringify(ordinary));
  assert.notEqual(await page.evaluate(() => window.signInAnswer), UNHELD);
});
