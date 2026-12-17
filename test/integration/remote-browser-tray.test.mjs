import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { boot, ready, run, shows } from './bios.mjs';
import { model, startHub } from './fake-hub.mjs';
import { linkNode } from './linked-node.mjs';
import {
  cdpNode,
  chrome,
  fakeExtension,
  items,
  join,
  on,
  port,
} from './remote-browser-fixture.mjs';

const NO_GRANT =
  "EACCES: browser control from this device is off; turn on Browser for it in SLICC's Linked devices";

const SWITCHED_OFF = "EACCES: browser control from linked devices is off in SLICC's settings";

const REVOKED = 'EACCES: the owner took this access back';

const STOPPED = 'ECONNRESET: stopped in SLICC';

async function awaitState(what, look, ms = 30000) {
  const end = Date.now() + ms;
  for (;;) {
    const seen = await look();
    if (seen.ok) return seen;
    if (Date.now() >= end) assert.fail(`waited ${ms} ms for ${what}; saw ${JSON.stringify(seen)}`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

async function holds(what, look, ms) {
  const start = Date.now();
  while (Date.now() - start < ms) {
    const seen = await look();
    if (!seen.ok)
      assert.fail(
        `${what} stopped holding after ${Date.now() - start} ms; saw ${JSON.stringify(seen)}`
      );
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

const setSwitch = (page, value) =>
  page.evaluate(
    (value) => document.querySelector('slicc-app').model.switches.set('remote-browser', value),
    value
  );

async function pairEndpoint(t, page, key) {
  const token = randomBytes(16).toString('base64url');
  const posts = [];
  const server = createServer(async (request, response) => {
    const cors = {
      'access-control-allow-origin': request.headers.origin ?? '*',
      'access-control-allow-methods': 'POST',
      'access-control-allow-headers': 'content-type',
      'access-control-allow-private-network': 'true',
      vary: 'origin',
    };
    if (request.method === 'OPTIONS') {
      response.writeHead(204, cors);
      return response.end();
    }
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString() || '{}');
    posts.push(request.url);
    if (request.url !== '/slicc/v1/pair' || body.token !== token) {
      response.writeHead(403, cors);
      return response.end('{}');
    }
    const answer = await page.evaluate(
      ([key, sdp]) => globalThis.cdpNodes[key].accept(sdp),
      [key, body.offer]
    );
    response.writeHead(200, { ...cors, 'content-type': 'application/json' });
    response.end(JSON.stringify({ answer, name: 'slicc on paired' }));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return { port: server.address().port, token, posts };
}

test('a remote CLI over the tray needs its Browser grant; the switch, Stop and revoking reset its streams and take the chip at once, and a stream that ends on its own leaves it for 5 s', async (t) => {
  const hub = await startHub();
  t.after(() => hub.close());
  const page = await chrome.page(t);
  const slow = {};
  const extension = await fakeExtension(page, { slow });
  t.after(extension.close);
  await boot(page);
  await page.evaluate((url) => localStorage.setItem('slicc-os.tray-hub', url), hub.url);
  await page.reload();
  await ready(page);
  await page.until(() => document.querySelector('slicc-app').model.network.status().links?.joinUrl);
  const relay = setInterval(() => {
    const found = hub.fromLeader.filter((m) => m.type === 'bootstrap.ice_candidate');
    hub.fromLeader = hub.fromLeader.filter((m) => m.type !== 'bootstrap.ice_candidate');
    for (const m of found) {
      const key = m.controllerId === 'dev-seven' ? 'other' : 'far';
      page
        .evaluate(([key, c]) => globalThis.cdpNodes[key]?.candidate(c), [key, m.candidate])
        .catch(() => {});
    }
  }, 50);
  t.after(() => clearInterval(relay));

  const device = await join(page, hub, {
    key: 'far',
    name: 'slicc on far',
    controllerId: 'dev-far',
    runtime: 'slicc-link/1',
  });
  assert.match(device, /^[0-9a-f]{64}$/);
  const hello = await page.evaluate(() => globalThis.cdpNodes.far.hello);
  assert.ok(hello.caps.includes('cdp-in'), JSON.stringify(hello.caps));
  const row = async () =>
    (await model(page, (network) => network.status().links.devices)).find(
      (item) => item.id === device
    );
  assert.deepEqual((await row()).access, { control: false, browser: false });

  const denied = await on(page, 'far', 'open');
  assert.deepEqual(await on(page, 'far', 'answer', denied), { opened: null, reset: NO_GRANT });
  await setSwitch(page, false);
  const off = await on(page, 'far', 'open');
  assert.deepEqual(await on(page, 'far', 'answer', off), { opened: null, reset: SWITCHED_OFF });
  await setSwitch(page, true);

  await model(page, (network, id) => network.setAccess(id, 'browser', true), device);
  assert.deepEqual((await row()).access, { control: false, browser: true });
  await page.evaluate(() =>
    document.querySelector('slicc-app').shadowRoot.querySelector('[data-network]').click()
  );
  const shown = await page.within(
    30000,
    (id) => {
      const item = document
        .querySelector('slicc-app')
        .dock.content('network')
        ?.shadowRoot?.querySelector(`li[data-device="${id}"]`);
      const toggle = item?.querySelector('[data-action="access-browser"]');
      if (!toggle) return false;
      item.scrollIntoView({ block: 'center' });
      return { label: toggle.textContent.trim(), checked: toggle.checked };
    },
    device
  );
  assert.deepEqual(shown, { label: 'Browser', checked: true });
  for (const theme of ['light', 'dark']) {
    await page.evaluate((value) => {
      const app = document.querySelector('slicc-app');
      if (app.color !== value) app.toggleColor();
    }, theme);
    await page.until((value) => document.querySelector('slicc-app').color === value, theme);
    await page.screenshot(new URL(`linked-devices-browser-${theme}.png`, page.dir));
  }
  const first = await on(page, 'far', 'open');
  const answered = await on(page, 'far', 'answer', first);
  assert.equal(answered.reset, null);
  assert.deepEqual(answered.opened.version.slicc, { route: 'extension' });
  const version = await on(page, 'far', 'call', first, 'Browser.getVersion');
  assert.equal(typeof version.result.product, 'string');
  const [chip] = await items(page);
  assert.equal(chip.asker, 'SLICC on far');

  await page.evaluate((id) => document.querySelector('slicc-app').model.live.act(id), chip.id);
  assert.equal(await on(page, 'far', 'gone', first), STOPPED);
  assert.deepEqual(await items(page), []);

  const second = await on(page, 'far', 'open');
  await on(page, 'far', 'answer', second);
  const [after] = await items(page);
  assert.equal(after.asker, 'SLICC on far');
  assert.notEqual(after.id, chip.id);
  await model(page, (network, id) => network.setAccess(id, 'browser', false), device);
  assert.equal(await on(page, 'far', 'gone', second), REVOKED);
  assert.deepEqual(await items(page), []);
  await model(page, (network, id) => network.setAccess(id, 'browser', true), device);

  slow['Browser.getVersion'] = 3000;
  const versions = () => extension.sent.filter((method) => method === 'Browser.getVersion').length;
  const before = versions();
  const opening = await on(page, 'far', 'open');
  await awaitState(
    'seven to send the held Browser.getVersion for the opening stream',
    async () => ({
      ok: versions() > before,
      versions: versions(),
      before,
      stream: await page.evaluate((id) => {
        const { opened, reset } = globalThis.cdpNodes.far.streams.get(id);
        return { opened, reset };
      }, opening),
      last: extension.sent.slice(-5),
    })
  );
  await model(page, (network, id) => network.setAccess(id, 'browser', false), device);
  assert.deepEqual(await on(page, 'far', 'answer', opening), { opened: null, reset: REVOKED });
  delete slow['Browser.getVersion'];
  await holds(
    'no chip and no OPENED for the revoked stream while its held version answer arrives',
    async () => {
      const list = await items(page);
      const opened = await page.evaluate(
        (id) => globalThis.cdpNodes.far.streams.get(id).opened,
        opening
      );
      return { ok: list.length === 0 && opened === null, items: list, opened };
    },
    3500
  );
  await model(page, (network, id) => network.setAccess(id, 'browser', true), device);

  const third = await on(page, 'far', 'open');
  await on(page, 'far', 'answer', third);
  assert.equal((await items(page)).length, 1);
  await setSwitch(page, false);
  assert.equal(await on(page, 'far', 'gone', third), SWITCHED_OFF);
  assert.deepEqual(await items(page), []);
  const blocked = await on(page, 'far', 'open');
  assert.equal((await on(page, 'far', 'answer', blocked)).reset, SWITCHED_OFF);
  await setSwitch(page, true);

  const last = await on(page, 'far', 'open');
  await on(page, 'far', 'answer', last);
  assert.equal((await items(page)).length, 1);
  await on(page, 'far', 'end', last);
  await on(page, 'far', 'ended', last);
  const ended = Date.now();
  await holds(
    'the chip lingering for 3 s after the END',
    async () => {
      const list = await items(page);
      return { ok: list.length === 1, items: list, since: Date.now() - ended };
    },
    3000
  );
  await page.within(15000, () =>
    document
      .querySelector('slicc-app')
      .model.live.items()
      .every((item) => item.kind !== 'cdp')
  );
  assert.ok(Date.now() - ended >= 4500, `${Date.now() - ended} ms`);

  const lingering = await on(page, 'far', 'open');
  await on(page, 'far', 'answer', lingering);
  await on(page, 'far', 'end', lingering);
  await on(page, 'far', 'ended', lingering);
  assert.equal((await items(page)).length, 1);
  await model(page, (network, id) => network.setAccess(id, 'browser', false), device);
  assert.deepEqual(await items(page), []);
  await model(page, (network, id) => network.setAccess(id, 'browser', true), device);

  const streaming = await on(page, 'far', 'open');
  await on(page, 'far', 'answer', streaming);
  assert.equal((await items(page)).length, 1);
  await model(page, (network, id) => network.unlink(id), device);
  assert.equal(await on(page, 'far', 'gone', streaming), REVOKED);
  assert.deepEqual(await items(page), []);

  const seven = await join(page, hub, {
    key: 'other',
    name: 'seven elsewhere',
    controllerId: 'dev-seven',
    runtime: 'slicc-seven/1',
  });
  assert.ok(seven);
  const sevenHello = await page.evaluate(() => globalThis.cdpNodes.other.hello);
  assert.equal((sevenHello.caps ?? []).includes('cdp-in'), false, JSON.stringify(sevenHello));
  const refused = await on(page, 'other', 'open');
  assert.match((await on(page, 'other', 'answer', refused)).reset, /^EACCES/);
});

test('a computer linked only with slicc open or slicc pair is told to link with the join URL: its cdp and agent OPENs get the paired-only refusals', async (t) => {
  const page = await chrome.page(t);
  await boot(page);
  await ready(page);
  await page.evaluate(cdpNode, { key: 'paired', name: 'slicc on paired', mode: 'paired' });
  const fingerprint = await page.evaluate(() => globalThis.cdpNodes.paired.fingerprint);
  assert.match(fingerprint, /^[0-9a-f]{64}$/);
  const { port, token, posts } = await pairEndpoint(t, page, 'paired');
  const text = `#slicc-pair=${port}.${token}.${fingerprint}`;
  await model(page, (network, text) => network.pairComputer(text), text);
  await page.within(30000, () => {
    const state = document.querySelector('slicc-app').model.network.status().links?.pairing?.state;
    return state === 'confirm' && state;
  });
  await model(page, (network) => network.confirmPairing());
  await awaitState('the paired node to get seven’s HELLO', async () => {
    const hello = await page.evaluate(() => globalThis.cdpNodes.paired.hello);
    return { ok: hello !== null, hello, posts };
  });
  const hello = await page.evaluate(() => globalThis.cdpNodes.paired.hello);
  assert.ok(hello.caps.includes('cdp-in'), JSON.stringify(hello.caps));
  assert.equal(hello.caps.includes('agent'), false, JSON.stringify(hello.caps));

  const browser = await on(page, 'paired', 'open');
  assert.deepEqual(await on(page, 'paired', 'answer', browser), {
    opened: null,
    reset:
      "EACCES: a computer linked with slicc open or slicc pair can't drive this browser yet; link it with SLICC's join URL instead",
  });
  const agent = await on(page, 'paired', 'open', { kind: 'agent', op: 'watch' });
  assert.deepEqual(await on(page, 'paired', 'answer', agent), {
    opened: null,
    reset:
      "EACCES: a computer linked with slicc open or slicc pair can't control the agent yet; link it with SLICC's join URL instead",
  });
  assert.deepEqual(await items(page), []);
});

test('with only a linked slicc browser, the Browser panel lists an agent-driven tab and screenshots it', async (t) => {
  const page = await chrome.page(t);
  await page.init(() => {
    globalThis.sliccKernelDebug = true;
  });
  await boot(page);
  await ready(page);
  await linkNode(t, page, port);
  await page.until(
    () => document.querySelector('slicc-app').model.network.status().browser.via === 'link'
  );
  chrome.overrides.set(
    '/panel-link.html',
    '<!doctype html><title>Panel link</title><h1>Panel through link</h1>'
  );
  const target = new URL('/panel-link.html', chrome.url);
  target.hostname = 'localhost';
  await run(page, `playwright-cli open ${target.href} && echo opened-$?`);
  await shows(page, 'opened-0');
  const tabs = await page
    .within(
      30000,
      (wanted) => {
        const listed = document
          .querySelector('slicc-app')
          .model.browser.list()
          .filter((tab) => tab.url === wanted);
        return listed.length > 0 && listed;
      },
      target.href
    )
    .catch(async (error) => {
      const seen = await page.evaluate(() => ({
        via: document.querySelector('slicc-app').model.network.status().browser,
        tabs: document.querySelector('slicc-app').model.browser.list(),
        owned: sessionStorage.getItem('slicc-os.browser.tabs'),
      }));
      throw new Error(`${error.message}; saw ${JSON.stringify(seen)}`);
    });
  assert.equal(tabs[0].url, target.href, JSON.stringify(tabs));
  const shot = await page
    .evaluate((id) => document.querySelector('slicc-app').model.browser.screenshot(id), tabs[0].id)
    .catch((error) => {
      throw new Error(`screenshot failed: ${error.message}; tab ${JSON.stringify(tabs[0])}`);
    });
  assert.match(shot, /^data:image\/jpeg;base64,\/9j\//, shot.slice(0, 64));
  await run(page, 'playwright-cli close && echo closed-$?');
  await shows(page, 'closed-0');
});
