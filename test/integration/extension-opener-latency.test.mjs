import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ready } from './bios.mjs';
import { CURRENT_EXTENSION, realExtension, SEVEN } from './real-extension.mjs';

const READS = 8;
const TITLE = 'Ordinary read fixture';

async function connect() {
  const { browserHook } = await import('/os/cdp.js');
  const { pageClient } = await import('/os/browser.js');
  const connection = await browserHook()({ runtime: 'extension', stamp: { uid: 0, user: 'root' } });
  const client = pageClient(() => connection, window);
  const call = async (method, ...args) => {
    try {
      return await client.call(method, ...args);
    } catch (error) {
      throw new Error(`${method} ${error.message.endsWith('timed out') ? 'timed out' : 'failed'}`);
    }
  };
  globalThis.openerSample = { call, close: () => connection.close() };
  return {
    route: (await call('Browser.getVersion')).slicc?.route,
    extension: globalThis.sliccExtension.version,
  };
}

async function subjects(url, openerUrl) {
  const { targetInfos } = await globalThis.openerSample.call('Target.getTargets');
  const pages = targetInfos.filter((info) => info.type === 'page');
  const parent = pages.find((info) => info.url === openerUrl && !info.openerId);
  const matches = pages.filter((info) => info.url === url);
  const direct = matches.find((info) => !info.openerId);
  const popup = parent && matches.find((info) => info.openerId === parent.targetId);
  if (matches.length !== 2 || !direct || !popup)
    throw new Error(
      `fixture pages: ${matches.length}, direct: ${!!direct}, ordinary opener: ${!!popup}`
    );
  return { noOpener: direct.targetId, ordinaryOpener: popup.targetId };
}

async function batch(session, reads, expected) {
  const { call } = globalThis.openerSample;
  const params = { expression: 'document.title', returnByValue: true };
  const start = performance.now();
  for (let i = 0; i < reads; i++) {
    const { result, exceptionDetails } = await call('Runtime.evaluate', params, session);
    if (exceptionDetails || result?.value !== expected)
      throw new Error(`read ${i + 1} of ${reads} did not return the fixture title`);
  }
  return Number((performance.now() - start).toFixed(1));
}

test('ordinary opener latency through the pinned real extension', async (t) => {
  const real = await realExtension({ extension: CURRENT_EXTENSION });
  t.after(() => real.close());
  const seven = await real.page(t);
  await seven.goto(SEVEN);
  await ready(seven);

  const path = '/opener-latency-read.html';
  const url = new URL(path, real.url);
  url.hostname = 'localhost';
  const opener = new URL('/opener-latency-parent.html', url);
  real.overrides.set(path, `<!doctype html><title>${TITLE}</title>`);
  real.overrides.set(
    opener.pathname,
    `<!doctype html><a href="${path}" target="_blank" rel="opener">Open</a>`
  );
  const direct = await seven.tab();
  await direct.goto(url.href);
  const parent = await seven.tab();
  await parent.goto(opener.href);
  await parent.send('Runtime.evaluate', {
    expression: 'document.querySelector("a").click()',
    userGesture: true,
  });

  const { product: chrome } = await real.cdp.send('Browser.getVersion');
  assert.ok(
    /^(?:Headless)?Chrome\/\d+(?:\.\d+){3}$/.test(chrome),
    'expected the fixture Chrome version'
  );
  try {
    const version = await seven.evaluate(connect);
    assert.ok(version.route === 'extension', 'expected the guarded extension route');
    assert.ok(
      version.extension === CURRENT_EXTENSION.version,
      'expected the fixture extension pin'
    );
    const targets = await seven.until(subjects, url.href, opener.href);
    await parent.send('Page.bringToFront');
    const sessions = {};
    for (const [leg, targetId] of Object.entries(targets)) {
      const session = await seven.evaluate(async (targetId) => {
        const { sessionId } = await globalThis.openerSample.call('Target.attachToTarget', {
          targetId,
          flatten: true,
        });
        return sessionId;
      }, targetId);
      assert.ok(session, `${leg} has a page session`);
      await seven.until(
        async (session, expected) => {
          const { result } = await globalThis.openerSample.call(
            'Runtime.evaluate',
            {
              expression: 'document.readyState === "complete" && document.title',
              returnByValue: true,
            },
            session
          );
          return result?.value === expected;
        },
        session,
        TITLE
      );
      sessions[leg] = session;
    }
    const batchMs = { noOpener: [], ordinaryOpener: [] };
    for (const leg of ['noOpener', 'ordinaryOpener', 'ordinaryOpener', 'noOpener'])
      batchMs[leg].push(await seven.evaluate(batch, sessions[leg], READS, TITLE));
    console.log(
      'OPENER-LATENCY',
      JSON.stringify({ ...version, chrome, readsPerBatch: READS, batchMs })
    );
  } finally {
    await seven.evaluate(() => globalThis.openerSample?.close());
  }
});
