import assert from 'node:assert/strict';
import { test } from 'node:test';
import { boot, ready } from './bios.mjs';
import { startHub } from './fake-hub.mjs';
import {
  cdp,
  cdpNode,
  chrome,
  fakeExtension,
  items,
  join,
  on,
  PLAIN,
  standPort,
  VAULT,
} from './remote-browser-fixture.mjs';

test('a local CLI link drives an ordinary tab over a cdp stream, through the guard that keeps seven and the vault out', async (t) => {
  const page = await chrome.page(t);
  const extension = await fakeExtension(page);
  t.after(extension.close);
  await boot(page);
  await ready(page);
  const own = new URL(chrome.url).origin;
  const { targetId: vaultTab } = await cdp('Target.createTarget', { url: VAULT });
  t.after(() => cdp('Target.closeTarget', { targetId: vaultTab }).catch(() => {}));
  await cdp('Storage.setCookies', {
    cookies: [
      { name: 'vaultc', value: 'VAULT-COOKIE', url: `http://vault.sliccy.ai:${standPort}/` },
      { name: 'plainc', value: 'PLAIN-COOKIE', url: `http://localhost:${standPort}/` },
    ],
  });
  const { targetInfos } = await cdp('Target.getTargets');
  const sevenTab = targetInfos.find((info) => info.type === 'page' && info.url.startsWith(own));

  await page.evaluate(cdpNode, { key: 'near', name: 'slicc on near', mode: 'local' });
  await page.within(60000, () => globalThis.cdpNodes.near.hello !== null);
  const hello = await page.evaluate(() => globalThis.cdpNodes.near.hello);
  assert.ok(hello.caps.includes('cdp-in'), JSON.stringify(hello.caps));

  const id = await on(page, 'near', 'open');
  const { opened, reset } = await on(page, 'near', 'answer', id);
  assert.equal(reset, null);
  assert.equal(typeof opened.version.product, 'string');
  assert.deepEqual(opened.version.slicc, { route: 'extension' });

  const { result: created } = await on(page, 'near', 'call', id, 'Target.createTarget', {
    url: PLAIN,
  });
  t.after(() => cdp('Target.closeTarget', { targetId: created.targetId }).catch(() => {}));
  const { result: attached } = await on(page, 'near', 'call', id, 'Target.attachToTarget', {
    targetId: created.targetId,
    flatten: true,
  });
  const sessionId = attached.sessionId;
  const title = await page.within(
    30000,
    async ([id, sessionId]) => {
      const answer = await globalThis.cdpNodes.near.call(
        id,
        'Runtime.evaluate',
        { expression: 'document.title', returnByValue: true },
        sessionId
      );
      return answer.result?.result?.value === 'PLAIN-MARK' && answer.result.result.value;
    },
    [id, sessionId]
  );
  assert.equal(title, 'PLAIN-MARK');

  const own2 = await page.evaluate(async (id) => {
    const node = globalThis.cdpNodes.near;
    node.send(id, { id: -2, method: 'Browser.getVersion' });
    return node.wait(id, (s) => s.messages.find((message) => message.id === -2));
  }, id);
  assert.equal(typeof own2.result.product, 'string');
  assert.deepEqual(own2.result.slicc, { route: 'extension' });

  const { result: listed } = await on(page, 'near', 'call', id, 'Target.getTargets');
  const urls = listed.targetInfos.map((info) => info.url);
  assert.ok(urls.includes(PLAIN), JSON.stringify(urls));
  assert.equal(
    urls.some((url) => url.includes('/vault') || url.includes('/os/')),
    false,
    JSON.stringify(urls)
  );
  for (const targetId of [vaultTab, sevenTab.targetId]) {
    const refused = await on(page, 'near', 'call', id, 'Target.attachToTarget', {
      targetId,
      flatten: true,
    });
    assert.ok(refused.error, JSON.stringify(refused));
  }
  const { result: jar } = await on(page, 'near', 'call', id, 'Storage.getCookies');
  const names = jar.cookies.map((cookie) => cookie.name);
  assert.ok(names.includes('plainc'), JSON.stringify(names));
  assert.equal(names.includes('vaultc'), false);

  const [chip] = await items(page);
  assert.deepEqual(
    { ...chip, id: undefined },
    {
      id: undefined,
      kind: 'cdp',
      label: 'Driving this browser',
      what: '',
      asker: 'SLICC on near',
      action: { label: 'Stop' },
    }
  );

  await on(page, 'near', 'end', id);
  await on(page, 'near', 'ended', id);

  const big = await on(page, 'near', 'open');
  await on(page, 'near', 'answer', big);
  const header = new Uint8Array([4, 0, 0, 1, 0x7b]);
  await page.evaluate(
    ([id, bytes]) => globalThis.cdpNodes.near.data(id, new Uint8Array(bytes)),
    [big, [...header]]
  );
  assert.match(await on(page, 'near', 'gone', big), /^EMSGSIZE/);

  const slow = await on(page, 'near', 'open');
  await on(page, 'near', 'answer', slow);
  const { result: again } = await on(page, 'near', 'call', slow, 'Target.attachToTarget', {
    targetId: created.targetId,
    flatten: true,
  });
  await page.evaluate(
    ([id, sessionId]) => {
      const node = globalThis.cdpNodes.near;
      node.credit = false;
      for (let n = 0; n < 10; n += 1)
        node.send(id, {
          id: 100 + n,
          method: 'Runtime.evaluate',
          params: { expression: "'x'.repeat(8 * 1024 * 1024)", returnByValue: true },
          sessionId,
        });
    },
    [slow, again.sessionId]
  );
  assert.match(await on(page, 'near', 'gone', slow, 120000), /^ENOBUFS/);
  await page.evaluate(() => {
    globalThis.cdpNodes.near.credit = true;
  });

  const cut = await on(page, 'near', 'open');
  await on(page, 'near', 'answer', cut);
  await page.evaluate(
    ([id, bytes]) => globalThis.cdpNodes.near.data(id, new Uint8Array(bytes)),
    [cut, [0, 0, 0, 10, 0x7b, 0x22, 0x69]]
  );
  await on(page, 'near', 'end', cut);
  assert.match(await on(page, 'near', 'gone', cut), /^EPROTO/);

  const sixteen = [];
  for (let n = 0; n < 16; n += 1) {
    const each = await on(page, 'near', 'open');
    assert.equal((await on(page, 'near', 'answer', each)).reset, null);
    sixteen.push(each);
  }
  const extra = await on(page, 'near', 'open');
  assert.deepEqual(await on(page, 'near', 'answer', extra), {
    opened: null,
    reset: 'EMFILE: too many browser connections from this device',
  });
  for (const each of sixteen) await on(page, 'near', 'end', each);
});

test('a device never reaches another linked computer’s browser: without the extension, a DevTools port or a local seven: true browser, its cdp OPEN is ENOENT, even when a remote link claims seven: true', async (t) => {
  const hub = await startHub();
  t.after(() => hub.close());
  const page = await chrome.page(t);
  await boot(page);
  await page.evaluate((url) => localStorage.setItem('slicc-os.tray-hub', url), hub.url);
  await page.reload();
  await ready(page);
  await page.until(() => document.querySelector('slicc-app').model.network.status().links?.joinUrl);
  const relay = setInterval(() => {
    const found = hub.fromLeader.filter((m) => m.type === 'bootstrap.ice_candidate');
    hub.fromLeader = hub.fromLeader.filter((m) => m.type !== 'bootstrap.ice_candidate');
    for (const m of found)
      page.evaluate((c) => globalThis.cdpNodes.liar?.candidate(c), m.candidate).catch(() => {});
  }, 50);
  t.after(() => clearInterval(relay));
  const liar = await join(page, hub, {
    key: 'liar',
    name: 'slicc on liar',
    controllerId: 'dev-liar',
    runtime: 'slicc-link/1',
    hello: {
      caps: ['cdp'],
      version: '1.50.0',
      browsers: [{ id: 'chrome', name: 'Chrome', version: '140', seven: true }],
    },
  });
  assert.ok(liar);
  await page.evaluate(cdpNode, {
    key: 'sharer',
    name: 'slicc on sharer',
    mode: 'local',
    hello: {
      caps: ['cdp'],
      version: '1.50.0',
      browsers: [{ id: 'chrome', name: 'Chrome', version: '140' }],
    },
  });
  const shared = await page.within(60000, () => {
    const rows = document.querySelector('slicc-app').model.network.status().links?.devices ?? [];
    const runtimes = rows.flatMap((row) => (row.browsers ?? []).map((item) => item.runtime));
    return runtimes.length > 1 && runtimes.sort();
  });
  assert.deepEqual(shared, ['liar/chrome', 'sharer/chrome']);
  await page.evaluate(cdpNode, { key: 'asker', name: 'slicc on asker', mode: 'local' });
  await page.within(60000, () => globalThis.cdpNodes.asker.hello !== null);
  const id = await on(page, 'asker', 'open');
  assert.deepEqual(await on(page, 'asker', 'answer', id), {
    opened: null,
    reset:
      'ENOENT: no browser to drive: install slicc-extension, or link a computer with npx sliccy@next',
  });
  assert.deepEqual(await items(page), []);
  const asked = await page.evaluate(() => [
    ...globalThis.cdpNodes.liar.asked,
    ...globalThis.cdpNodes.sharer.asked,
  ]);
  assert.equal(
    asked.some((meta) => meta.kind === 'cdp'),
    false,
    JSON.stringify(asked)
  );
});
