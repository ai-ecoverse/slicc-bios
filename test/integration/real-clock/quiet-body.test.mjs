import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { after, test } from 'node:test';
import { boot, run, screen, shows } from '../bios.mjs';
import { launch } from '../chrome.mjs';
import { stockLimits } from './stock.mjs';

const DELAYS = { quiet: 50, missed: 95, near: 110 };
const BOUND = 120;
const MARGIN = 30;
const MAX_TIME = BOUND + MARGIN + 20;
const HOST = 'quiet.example.test';
const CUT = 'curl: (18) transfer closed with outstanding read data remaining';

const open = new Set();
const held = new Map();
const server = createServer((request, response) => {
  const cors = {
    'access-control-allow-origin': '*',
    'access-control-allow-methods': 'GET, OPTIONS',
    'access-control-allow-headers': request.headers['access-control-request-headers'] ?? '*',
  };
  if (request.method === 'OPTIONS') {
    response.writeHead(204, cors);
    response.end();
    return;
  }
  const name = request.url.slice(1);
  const since = Date.now();
  response.writeHead(200, { ...cors, 'content-type': 'text/plain', 'cache-control': 'no-store' });
  response.flushHeaders();
  open.add(response);
  response.on('close', () => {
    open.delete(response);
    held.set(name, { ms: Date.now() - since, finished: response.writableFinished });
  });
  if (name === 'missed') response.write('keepalive\n');
  const delay = DELAYS[name];
  if (delay === undefined) return;
  const timer = setTimeout(() => response.end(`spoke after ${delay} s\n`), delay * 1000);
  response.on('close', () => clearTimeout(timer));
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const url = `http://${HOST}:${server.address().port}`;

const chrome = await launch({ args: [`--host-resolver-rules=MAP ${HOST} 127.0.0.1`] });
after(async () => {
  for (const response of open) response.destroy();
  server.close();
  await chrome.close();
});

const names = [...Object.keys(DELAYS), 'silent'];

test(`on the real clock, in a tab the service worker controls, curl through seven's page fetch gets response bodies quiet for ${Object.values(DELAYS).join(', ')} s, and one silent from the start is cut at the stock ${BOUND} s for its idle body, not sooner and not by curl`, {
  timeout: 10 * 60 * 1000,
}, async (t) => {
  const page = await chrome.page(t);
  await boot(page);
  await stockLimits(page);
  assert.equal(await page.evaluate(() => document.documentElement.dataset.transport), 'page');
  assert.ok(
    await page.evaluate(() => !!navigator.serviceWorker.controller),
    "seven's tab is controlled by its service worker"
  );
  const files = (suffix) => names.map((name) => `/tmp/${name}.${suffix}`).join(' ');
  await run(
    page,
    `clear; for name in ${names.join(' ')}; do ( start=$(date +%s); curl -sS --max-time ${MAX_TIME} ${url}/$name > /tmp/$name.out 2> /tmp/$name.err; echo "$name rc=$? after $(( $(date +%s) - start )) s" > /tmp/$name.done ) & done; wait; cat ${files('done')} ${files('out')}; for name in ${names.join(' ')}; do printf '%s err: %s\\n' $name "$(cat /tmp/$name.err)"; done; echo fetched-$((40 + 2))`
  );
  await shows(page, 'fetched-42', (MAX_TIME + 40) * 1000);
  const text = await screen(page);
  const done = Object.fromEntries(
    names.map((name) => {
      const found = text.match(new RegExp(`${name} rc=(\\d+) after (\\d+) s`));
      assert.ok(found, `${name} finished: ${text}`);
      return [name, { rc: Number(found[1]), s: Number(found[2]) }];
    })
  );
  t.diagnostic(JSON.stringify({ done, held: Object.fromEntries(held) }));
  for (const [name, delay] of Object.entries(DELAYS)) {
    assert.equal(done[name].rc, 0, `${name}: ${text}`);
    assert.ok(done[name].s >= delay - 1, `${name}: ${text}`);
    assert.ok(text.includes(`spoke after ${delay} s`), `${name}: ${text}`);
    assert.equal(held.get(name)?.finished, true, `${name} ended its own body`);
  }
  const silent = done.silent;
  assert.equal(silent.rc, 18, text);
  assert.ok(silent.s >= BOUND - 5 && silent.s <= BOUND + MARGIN, text);
  assert.ok(
    text.includes(`silent err: ${CUT}`),
    `curl said the silent body was cut short: ${text}`
  );
  const closed = held.get('silent');
  assert.equal(closed?.finished, false, 'the server never ended the silent body');
  assert.ok(
    closed.ms >= (BOUND - 5) * 1000 && closed.ms <= (BOUND + MARGIN) * 1000,
    `the client closed the silent body after ${closed?.ms} ms`
  );
  assert.deepEqual(page.errors, []);
});
