import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { AGAIN } from '../../src/seed/update.js';
import { eventually, ready } from './bios.mjs';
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
const BROKE = 'seven broke while it answered';
const BREAK = `(() => { globalThis.sliccStream ??= ReadableStream; globalThis.ReadableStream = function ReadableStream() { throw new TypeError(${JSON.stringify(BROKE)}); }; return true; })()`;
const MEND =
  '(() => { if (globalThis.sliccStream) globalThis.ReadableStream = globalThis.sliccStream; delete globalThis.sliccStream; return true; })()';
const BUSY = 2000;
const PROBE = 'update-check-probe';
const LIVE = 10000;

async function inWorker(sessionId, expression) {
  const { result, exceptionDetails } = await chrome.cdp.send(
    'Runtime.evaluate',
    { expression, returnByValue: true },
    sessionId
  );
  assert.equal(result?.value, true, exceptionDetails?.text ?? `${expression} gave ${result?.type}`);
}

async function intercepting(sessionId, probe, caught) {
  const expression = `fetch(${JSON.stringify(probe)}, { cache: 'no-store' }).then(({ status }) => status, (error) => error.message)`;
  const deadline = Date.now() + LIVE;
  const got = [];
  while (!caught.has(sessionId)) {
    if (Date.now() > deadline) {
      assert.fail(
        `Fetch.enable answered, but Fetch paused none of the ${got.length} fetches of ${probe} the service worker made in ${LIVE} ms; they got ${[...new Set(got)].join(', ')}`
      );
    }
    const { result, exceptionDetails } = await chrome.cdp.send(
      'Runtime.evaluate',
      { expression, awaitPromise: true, returnByValue: true },
      sessionId
    );
    got.push(result?.value ?? exceptionDetails?.text);
  }
}

async function answering(origin, asked, script, { broken = false } = {}) {
  const seen = [];
  const sessions = new Set();
  const enabled = new Set();
  const caught = new Set();
  const probe = new URL(PROBE, asked).href;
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
    if (params.request.url === probe) {
      caught.add(sessionId);
      chrome.cdp
        .send('Fetch.fulfillRequest', { requestId: params.requestId, responseCode: 204 }, sessionId)
        .catch(() => undefined);
      return;
    }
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
      .send(
        'Fetch.enable',
        { patterns: [{ urlPattern: asked }, { urlPattern: probe }] },
        attached.sessionId
      )
      .then(() => enabled.add(attached.sessionId))
      .catch(() => undefined);
  }
  assert.ok(enabled.size > 0, `no service worker of ${origin} to answer for ${asked}`);
  const stop = async () => {
    off();
    if (broken) for (const sessionId of enabled) await inWorker(sessionId, MEND);
    for (const sessionId of sessions)
      await chrome.cdp.send('Target.detachFromTarget', { sessionId }).catch(() => undefined);
  };
  try {
    for (const sessionId of enabled) await intercepting(sessionId, probe, caught);
    if (broken) for (const sessionId of enabled) await inWorker(sessionId, BREAK);
  } catch (error) {
    await stop();
    throw error;
  }
  return { seen, stop };
}

const COMPONENTS = [
  { id: 'bios', what: 'the BIOS packages', file: 'packages/pnpm-lock.yaml' },
  { id: 'agent', what: 'the agent', file: 'packages/agent/pnpm-lock.yaml' },
  { id: 'tailscale', what: 'Tailscale', file: 'packages/tailscale/pnpm-lock.yaml' },
];

function checker(page, origin, id, asked) {
  return async (script, options) => {
    const answers = await answering(origin, asked, script, options);
    try {
      return { row: await retried(page, id), seen: answers.seen };
    } finally {
      await answers.stop();
    }
  };
}

function retried(page, id) {
  return page.evaluate(async (id) => {
    const { updates } = document.querySelector('slicc-app').model;
    await updates.act(id, 'retry');
    return updates.get(id);
  }, id);
}

async function busy(origin, bios, lock) {
  const beacon = new URL(`update-check-busy-${Date.now()}`, lock);
  const served = `/${beacon.pathname.slice(bios.length)}`;
  const { targetInfos } = await chrome.cdp.send('Target.getTargets');
  const worker = targetInfos.find(
    ({ type, url }) => type === 'service_worker' && url.startsWith(`${origin}/`)
  );
  assert.ok(worker, `no service worker of ${origin} to keep busy`);
  const { sessionId } = await chrome.cdp.send('Target.attachToTarget', {
    targetId: worker.targetId,
    flatten: true,
  });
  const release = () =>
    chrome.cdp.send('Target.detachFromTarget', { sessionId }).catch(() => undefined);
  const expression = `(() => { void fetch(${JSON.stringify(beacon.href)}, { cache: 'no-store' }).catch(() => null); const until = Date.now() + ${BUSY}; while (Date.now() < until); const free = Date.now(); return fetch(${JSON.stringify(lock)}, { cache: 'no-cache' }).then(({ status }) => ({ free, got: status }), (error) => ({ free, got: error.message })); })()`;
  const freed = chrome.cdp
    .send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, sessionId)
    .then(
      ({ result, exceptionDetails }) => result?.value ?? { free: NaN, got: exceptionDetails?.text }
    )
    .catch((error) => ({ free: NaN, got: error.message }));
  try {
    await eventually(() =>
      assert.ok(
        chrome.requests.includes(served),
        `the busy service worker's ${served} never reached seven, which was last asked for ${chrome.requests.slice(-3).join(', ')}`
      )
    );
  } catch (error) {
    await freed;
    await release();
    throw error;
  }
  return { freed, release };
}

const checked = (id) => document.querySelector('slicc-app').model.updates.get(id)?.checkedAt;

async function tailnetOn(page, bios) {
  await page.evaluate(async (from) => {
    const lock = await (await fetch(from, { cache: 'no-store' })).text();
    let dir = await navigator.storage.getDirectory();
    for (const part of ['var', 'lib', 'slicc', 'tailscale'])
      dir = await dir.getDirectoryHandle(part, { create: true });
    const writable = await (
      await dir.getFileHandle('pnpm-lock.yaml', { create: true })
    ).createWritable();
    await writable.write(lock);
    await writable.close();
    await document.querySelector('slicc-app').model.network.setTailnet(true);
  }, `${bios}packages/tailscale/pnpm-lock.yaml`);
}

for (const { name, origin, bios } of HOSTS) {
  test(`seven ${name}: the BIOS packages, agent and Tailscale checks try a 5xx or a network error once more after a second, and their errors name who answered`, {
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
    await page.until(checked, 'agent');
    const host = new URL(origin).host;

    for (const { id, what, file } of COMPONENTS) {
      const lock = `${origin}${bios}${file}`;
      const check = checker(page, origin, id, lock);
      const fails = (why) => said(why, what);
      if (id === 'tailscale') {
        await t.test('Tailscale is on, with its lockfile current', async () => {
          await tailnetOn(page, bios);
          await page.until(checked, 'tailscale');
        });
      }

      await t.test(`${id}: a 502 and then a 200 pass without an error`, async () => {
        const { row, seen } = await check([GATEWAY]);
        assert.equal(row.error, null);
        assert.notEqual(row.state, 'failed');
        assert.equal(seen.length, 2, `${lock} was asked ${seen.length} times`);
        assert.ok(seen[1] - seen[0] >= AGAIN - 100, `asked again after ${seen[1] - seen[0]} ms`);
      });

      await t.test(
        `${id}: two 502s fail the row naming the host, its server and its ray`,
        async () => {
          const { row, seen } = await check([GATEWAY, GATEWAY]);
          assert.equal(row.state, 'failed');
          assert.equal(row.error, fails(`${host} answered 502 (server cloudflare, ray ${RAY})`));
          assert.deepEqual(row.actions, ['retry']);
          assert.match(row.log, new RegExp(`^502 ${escaped(lock)}$`, 'm'));
          assert.equal(seen.length, 2, `${lock} was asked ${seen.length} times`);
        }
      );

      await t.test(`${id}: a 404 is not asked again`, async () => {
        const { row, seen } = await check([MISSING]);
        assert.equal(row.state, 'failed');
        assert.equal(row.error, fails(`${host} answered 404`));
        assert.equal(seen.length, 1, `${lock} was asked ${seen.length} times`);
      });

      await t.test(
        `${id}: a network error, twice, names the network and seven’s service worker`,
        async () => {
          const { row, seen } = await check([DROP, DROP]);
          assert.equal(row.state, 'failed');
          assert.equal(
            row.error,
            fails("the network wasn't reachable (seven's service worker answered 502)")
          );
          assert.match(
            row.log,
            new RegExp(`^502 ${escaped(lock)}: sw: ${escaped(`${bios}${file}`)} failed: `, 'm')
          );
          assert.equal(seen.length, 2, `${lock} was asked ${seen.length} times`);
        }
      );

      if (id === 'bios') {
        await t.test(
          `${id}: the fixture answers for the worker only once Fetch pauses its fetches, even when the worker was busy for ${BUSY / 1000} s as Fetch.enable answered`,
          async () => {
            const held = await busy(origin, bios, lock);
            try {
              const answers = await answering(origin, lock, [DROP, DROP]);
              const handed = Date.now();
              try {
                const { free, got } = await held.freed;
                assert.ok(
                  free <= handed,
                  `the fixture took over ${free - handed} ms before the worker was free, and the worker's next fetch of ${lock} got ${got}, with ${answers.seen.length} paused`
                );
                const row = await retried(page, id);
                assert.equal(row.state, 'failed');
                assert.equal(
                  answers.seen.length,
                  2,
                  `${lock} was asked ${answers.seen.length} times`
                );
              } finally {
                await answers.stop();
              }
            } finally {
              await held.release();
            }
          }
        );

        await t.test(
          `${id}: a 502 the worker makes for an error of its own names the worker, not the network`,
          async () => {
            const { row, seen } = await check([], { broken: true });
            assert.equal(row.state, 'failed');
            assert.equal(row.error, fails("seven's service worker answered 502"));
            assert.match(
              row.log,
              new RegExp(
                `^502 ${escaped(lock)}: sw: ${escaped(`${bios}${file}`)} failed: ${BROKE}$`,
                'm'
              )
            );
            assert.equal(seen.length, 2, `${lock} was asked ${seen.length} times`);
          }
        );
      }

      await t.test(`${id}: the next check that gets through clears the failure`, async () => {
        const { row, seen } = await check([]);
        assert.deepEqual([row.state, row.error], ['current', null]);
        assert.equal(seen.length, 1, `${lock} was asked ${seen.length} times`);
      });
    }
    await page.evaluate(() => document.querySelector('slicc-app').model.network.setTailnet(false));
  });
}
