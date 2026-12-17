import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  client,
  hub,
  load,
  PREVIEW,
  REFUSED,
  SEVEN,
  visitorPage,
} from './bridge-trust-fixture.mjs';
import { fakeBrowser, flush, OWN as protectedOrigin } from './guard-fake.mjs';

async function guarded() {
  const { guardProtected } = await load('guard.js');
  const { PREVIEW_ROUTE } = await load('bridge-cdp.js');
  const h = await hub(null);
  h.connect('c1', 'A');
  await h.settle();
  const cdp = client(
    guardProtected(h.bridge.connection(), [SEVEN], new Map(), PREVIEW_ROUTE, undefined, {
      kind: 'kernel',
      stamp: { uid: 0 },
    })
  );
  const attached = await cdp.call('Target.attachToTarget', {
    targetId: 'preview:A:c1',
    flatten: true,
  });
  const { sessionId } = attached.result;
  return { h, cdp, sessionId };
}

test('the preview route: the guard refuses what it refuses on the DevTools port, before the visitor sees it', async () => {
  const { h, cdp, sessionId } = await guarded();
  const version = await cdp.call('Browser.getVersion');
  assert.deepEqual(version.result.slicc, { route: 'preview' });
  for (const [method, params, session] of REFUSED) {
    const before = h.seen.c1.length;
    const answer = await cdp.call(method, params, session ? sessionId : undefined);
    assert.ok(answer?.error, `${method} is refused`);
    assert.ok(!h.seen.c1.slice(before).includes(method), `${method} never reaches the visitor`);
  }
  const cookies = await cdp.call('Network.getAllCookies', {}, sessionId);
  assert.deepEqual(cookies.result.cookies, []);
  assert.ok(!h.seen.c1.includes('Network.getAllCookies'));
  const title = await cdp.call(
    'Runtime.evaluate',
    { expression: 'document.title', returnByValue: true },
    sessionId
  );
  assert.equal(title.result.result.value, 'Shop', 'an ordinary visitor tab stays drivable');
});

test('the preview route: a visitor claiming a protected origin and URL changes nothing for real targets, at most cuts its own session, and is listed as a preview', async (t) => {
  const { guardProtected } = await load('guard.js');
  const { joined } = await load('bridge.js');
  const { PREVIEW_ROUTE } = await load('bridge-cdp.js');
  const claimed = visitorPage({ href: `${protectedOrigin}/vault`, title: 'vault' });
  const h = await hub(null, { pages: { c1: claimed } });
  h.connect('c1', 'A', { origin: protectedOrigin });
  await h.settle();
  const p = fakeBrowser(t, {
    protect: (raw, own) =>
      joined(
        guardProtected(raw, own, new Map(), undefined),
        guardProtected(h.bridge.connection(), own, new Map(), PREVIEW_ROUTE, undefined, {
          kind: 'kernel',
        })
      ),
  });
  p.send = p.request;
  p.page('ordinary', 'https://ordinary.invalid/page');
  p.page('vault', `${protectedOrigin}/x`);
  const listed = await p.send('Target.getTargets');
  const preview = listed.result.targetInfos.find((info) => info.targetId === 'preview:A:c1');
  assert.deepEqual(
    [preview.url, preview.browserContextId, preview.type],
    [PREVIEW, 'preview', 'page']
  );
  const real = await p.attach('ordinary');
  const before = await p.send('Runtime.evaluate', { expression: '1' }, real);
  assert.equal(before.result?.result?.value, 'ordinary content');
  const vault = await p.send('Target.attachToTarget', { targetId: 'vault', flatten: true });
  assert.ok(vault.error, "seven's real protected tab stays refused");
  const attached = await p.send('Target.attachToTarget', {
    targetId: 'preview:A:c1',
    flatten: true,
  });
  const own = attached.result?.sessionId;
  assert.ok(own, 'the preview target attaches');
  await p.send('Runtime.enable', {}, own);
  await flush();
  const read = await p.send(
    'Runtime.evaluate',
    { expression: 'location.href', returnByValue: true },
    own
  );
  assert.ok(
    read.error ||
      read.result.result.value === protectedOrigin ||
      read.result.result.value.startsWith(`${protectedOrigin}/`),
    "the preview session is cut or answers only with the visitor's own page"
  );
  assert.ok(
    !p.sent.some((m) => m.sessionId === own || m.params?.targetId === 'preview:A:c1'),
    'nothing of the preview session reaches the real browser'
  );
  assert.ok(!h.seen.c1.includes('Target.attachToTarget'));
  const after = await p.send('Runtime.evaluate', { expression: '1' }, real);
  assert.equal(after.result?.result?.value, 'ordinary content', 'the real target is unaffected');
  const again = await p.send('Target.attachToTarget', { targetId: 'vault', flatten: true });
  assert.ok(again.error, "seven's real protected tab is still refused after the claim");
});
