import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { AGAIN } from '../../src/seed/update.js';
import { ready } from './bios.mjs';
import { launch, RELEASES_KEY, VAULT_KEY } from './chrome.mjs';
import { startWww } from './fake-six.mjs';

const chrome = await launch({ tools: false, timeout: 120000 });
const www = await startWww(new URL(chrome.url));
after(async () => {
  await www.close();
  await chrome.close();
});

const HOSTS = [
  { name: 'at the root of its origin', origin: new URL(chrome.url).origin, bios: '/' },
  { name: 'under /7/ next to SLICC 6', origin: www.origin, bios: '/7/' },
];
const RAY = '8f3c1e2d4b5a6978-FRA';
const GATEWAY = {
  status: 502,
  headers: [
    { name: 'server', value: 'cloudflare' },
    { name: 'cf-ray', value: RAY },
    { name: 'content-type', value: 'text/html' },
  ],
  body: '<title>502 Bad gateway</title>',
};
const MISSING = { status: 404, headers: [{ name: 'content-type', value: 'text/plain' }], body: '' };
const DROP = 'drop';
const said = (why, what = 'the BIOS packages') =>
  `Couldn't check ${what} for updates: ${why}. Retry, or check the network.`;
const escaped = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

async function answering(origin, asked, script) {
  const seen = [];
  const sessions = new Set();
  const enabled = new Set();
  const answer = ({ requestId }, sessionId) => {
    const next = script[seen.length];
    seen.push(Date.now());
    if (!next) return chrome.cdp.send('Fetch.continueRequest', { requestId }, sessionId);
    if (next === DROP) {
      return chrome.cdp.send(
        'Fetch.failRequest',
        { requestId, errorReason: 'ConnectionReset' },
        sessionId
      );
    }
    return chrome.cdp.send(
      'Fetch.fulfillRequest',
      {
        requestId,
        responseCode: next.status,
        responseHeaders: next.headers,
        body: Buffer.from(next.body).toString('base64'),
      },
      sessionId
    );
  };
  const off = chrome.cdp.on(({ method, params, sessionId }) => {
    if (method !== 'Fetch.requestPaused' || !enabled.has(sessionId)) return;
    if (params.request.url !== asked) return;
    answer(params, sessionId).catch(() => undefined);
  });
  const { targetInfos } = await chrome.cdp.send('Target.getTargets');
  for (const { targetId, type, url } of targetInfos) {
    if (type !== 'service_worker' || !url.startsWith(`${origin}/`)) continue;
    const attached = await chrome.cdp
      .send('Target.attachToTarget', { targetId, flatten: true })
      .catch(() => null);
    if (!attached) continue;
    sessions.add(attached.sessionId);
    await chrome.cdp
      .send('Fetch.enable', { patterns: [{ urlPattern: asked }] }, attached.sessionId)
      .then(() => enabled.add(attached.sessionId))
      .catch(() => undefined);
  }
  assert.ok(enabled.size > 0, `no service worker of ${origin} to answer for ${asked}`);
  return {
    seen,
    async stop() {
      off();
      for (const sessionId of sessions)
        await chrome.cdp.send('Target.detachFromTarget', { sessionId }).catch(() => undefined);
    },
  };
}

function checker(page, origin, bios) {
  const lock = `${origin}${bios}packages/pnpm-lock.yaml`;
  return async (script, { asked = lock, id = 'bios' } = {}) => {
    const answers = await answering(origin, asked, script);
    try {
      const row = await page.evaluate(async (id) => {
        const { updates } = document.querySelector('slicc-app').model;
        await updates.act(id, 'retry');
        return updates.get(id);
      }, id);
      return { row, seen: answers.seen };
    } finally {
      await answers.stop();
    }
  };
}

const checked = (id) => document.querySelector('slicc-app').model.updates.get(id)?.checkedAt;

for (const { name, origin, bios } of HOSTS) {
  test(`seven ${name}: the BIOS packages check tries a 5xx or a network error once more after a second, and its error names who answered`, {
    timeout: 20 * 60 * 1000,
  }, async (t) => {
    const page = await chrome.page(t);
    const keys = { [VAULT_KEY]: chrome.vault.origin, [RELEASES_KEY]: chrome.github.origin };
    await page.init(
      `() => { if (location.origin === ${JSON.stringify(origin)}) for (const [key, value] of Object.entries(${JSON.stringify(keys)})) if (!localStorage.getItem(key)) localStorage.setItem(key, value); }`
    );
    await page.goto(`${origin}${bios}`);
    await ready(page, undefined, { tools: false });
    const controller = await page.evaluate(() => navigator.serviceWorker.controller?.scriptURL);
    assert.equal(controller && new URL(controller).pathname, `${bios}sw.js`);
    await page.until(checked, 'bios');
    const host = new URL(origin).host;
    const lock = `${origin}${bios}packages/pnpm-lock.yaml`;
    const check = checker(page, origin, bios);

    await t.test('a 502 and then a 200 pass without an error', async () => {
      const { row, seen } = await check([GATEWAY]);
      assert.deepEqual([row.state, row.error, row.actions], ['current', null, []]);
      assert.equal(seen.length, 2, `${lock} was asked ${seen.length} times`);
      assert.ok(seen[1] - seen[0] >= AGAIN - 100, `asked again after ${seen[1] - seen[0]} ms`);
    });

    await t.test('two 502s fail the row naming the host, its server and its ray', async () => {
      const { row, seen } = await check([GATEWAY, GATEWAY]);
      assert.equal(row.state, 'failed');
      assert.equal(row.error, said(`${host} answered 502 (server cloudflare, ray ${RAY})`));
      assert.deepEqual(row.actions, ['retry']);
      assert.match(row.log, new RegExp(`^502 ${escaped(lock)}$`, 'm'));
      assert.equal(seen.length, 2, `${lock} was asked ${seen.length} times`);
    });

    await t.test('a 404 is not asked again', async () => {
      const { row, seen } = await check([MISSING]);
      assert.equal(row.state, 'failed');
      assert.equal(row.error, said(`${host} answered 404`));
      assert.equal(seen.length, 1, `${lock} was asked ${seen.length} times`);
    });

    await t.test(
      'a network error, twice, names the network and seven’s service worker',
      async () => {
        const { row, seen } = await check([DROP, DROP]);
        assert.equal(row.state, 'failed');
        assert.equal(
          row.error,
          said("the network wasn't reachable (seven's service worker answered 502)")
        );
        assert.match(
          row.log,
          new RegExp(
            `^502 ${escaped(lock)}: sw: ${escaped(`${bios}packages/pnpm-lock.yaml`)} failed: `,
            'm'
          )
        );
        assert.equal(seen.length, 2, `${lock} was asked ${seen.length} times`);
      }
    );

    await t.test('the next check that gets through clears the failure', async () => {
      const { row, seen } = await check([]);
      assert.deepEqual([row.state, row.error], ['current', null]);
      assert.equal(seen.length, 1);
    });

    await t.test('the agent row names who answered too, without a second try', async () => {
      const asked = `${origin}${bios}packages/agent/pnpm-lock.yaml`;
      await page.until(checked, 'agent');
      const { row, seen } = await check([GATEWAY], { asked, id: 'agent' });
      assert.equal(row.state, 'failed');
      assert.equal(
        row.error,
        said(`${host} answered 502 (server cloudflare, ray ${RAY})`, 'the agent')
      );
      assert.equal(seen.length, 1, `${asked} was asked ${seen.length} times`);
    });
  });
}
