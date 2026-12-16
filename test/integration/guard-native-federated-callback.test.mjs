import assert from 'node:assert/strict';
import test from 'node:test';
import { hosted, nativeFederation } from './native-federation.mjs';
import { within } from './remote-cdp-waits.mjs';

async function subscribe({ runtime, direct, callback }) {
  const { pageClient } = await import(new URL('browser.js', location.href));
  const conn = await globalThis.sliccBrowserHook({ runtime });
  const client = pageClient(() => conn, globalThis);
  const { targetInfos } = await client.call('Target.getTargets');
  const targets = targetInfos.filter((info) => info.type === 'page' && info.url === direct);
  if (targets.length !== 1) throw new Error(`ordinary start pages: ${targets.length}`);
  const { sessionId } = await client.call('Target.attachToTarget', {
    targetId: targets[0].targetId,
    flatten: true,
  });
  const result = Promise.withResolvers();
  let offers = 0;
  client.on((event) => {
    if (event.method !== 'Fetch.requestPaused') return;
    offers++;
    const p = event.params;
    if (
      event.sessionId !== sessionId ||
      p.request?.url !== callback ||
      p.request.method !== 'GET' ||
      p.resourceType !== 'Document'
    ) {
      result.resolve('unexpected pause');
      return;
    }
    client
      .call('Fetch.fulfillRequest', { requestId: p.requestId, responseCode: 204 }, sessionId)
      .then(
        () => result.resolve('fulfilled'),
        () => result.resolve('answer refused')
      );
  });
  await client.call(
    'Fetch.enable',
    {
      patterns: [{ urlPattern: `${callback}*`, requestStage: 'Request' }],
      handleAuthRequests: false,
    },
    sessionId
  );
  globalThis.syntheticReturn = {
    offers: () => offers,
    result: result.promise,
    close: () => conn.close(),
  };
}

for (const version of ['1.92.2', '1.94.0'])
  test(
    `a narrow same-tab return subscription on native link ${version} lets the cross-site page load and answers the callback locally`,
    hosted,
    async (t) => {
      const { direct, hop, redirects, gets, callback, callbackReceipts, page, context, runtime } =
        await nativeFederation(t, version);
      const final = redirects.get(hop);
      const tab = await context.newPage();
      await tab.goto(direct, { waitUntil: 'load', timeout: 30000 });
      await within(
        page.evaluate(subscribe, { runtime, direct, callback }),
        30000,
        'register the return consumer on the start page'
      );
      try {
        await tab.getByRole('link', { name: 'Next' }).click({ timeout: 30000 });
        await tab.waitForURL(final, { waitUntil: 'load', timeout: 30000 });
        assert.equal(tab.mainFrame().url(), final);
        assert.deepEqual(
          [direct, hop, final].map((url) => gets.get(url)),
          [1, 1, 1]
        );
        assert.equal(await page.evaluate(() => globalThis.syntheticReturn.offers()), 0);
        const replied = tab.waitForResponse(callback, { timeout: 30000 });
        const [response] = await Promise.all([
          replied,
          tab.getByRole('link', { name: 'Next' }).click({ noWaitAfter: true, timeout: 30000 }),
        ]);
        assert.equal(response.status(), 204);
        assert.equal(
          await within(
            page.evaluate(() => globalThis.syntheticReturn.result),
            10000,
            'local answer to the return GET'
          ),
          'fulfilled'
        );
        assert.equal(await page.evaluate(() => globalThis.syntheticReturn.offers()), 1);
      } finally {
        await page.evaluate(() => globalThis.syntheticReturn.close());
        assert.equal(callbackReceipts(), 0, 'no request of any method reached the return listener');
      }
    }
  );
