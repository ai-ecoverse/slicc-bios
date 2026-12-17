import assert from 'node:assert/strict';
import { test } from 'node:test';
import { boot, ready } from './bios.mjs';
import { chrome, fakeNode, KEY } from './link-fixture.mjs';

const dialled = (page) =>
  page.evaluate(async () => {
    const conn = await globalThis.sliccUplink.dial({ host: '203.0.113.20', port: 443 });
    const named = { exit: conn.exit ?? null, has: 'exit' in conn, remote: conn.remoteAddr };
    conn.close();
    return named;
  });

for (const [said, signal, expected] of [
  ['names the linked device as its exit', {}, (id) => `device:${id}`],
  [
    'names device:local:<node> for a slicc CLI on this computer',
    { node: 'H-FuXm3ZyTMQF_kkC0Y_qQ' },
    (id) => `device:${id}`,
  ],
  ['names no exit when the device id isn’t an exit id', { node: 'not a device id' }, () => null],
]) {
  test(`a connection the uplink dials through a linked device ${said}`, async (t) => {
    const page = await chrome.page(t);
    await page.init(() => {
      globalThis.sliccUplinkDebug = true;
    });
    await boot(page);
    await ready(page);
    await page.evaluate(fakeNode, KEY, {}, signal);
    await page.until(() =>
      document
        .querySelector('slicc-app')
        .model.network.status()
        .links?.devices.some((d) => d.state === 'connected')
    );
    const [device] = await page.evaluate(
      () => document.querySelector('slicc-app').model.network.status().links.devices
    );
    const conn = await dialled(page);
    assert.equal(conn.remote, '203.0.113.20:443');
    const want = expected(device.id);
    assert.deepEqual(
      { exit: conn.exit, has: conn.has },
      { exit: want, has: want !== null },
      JSON.stringify({ device: device.id, conn })
    );
  });
}

test('a connected kernel client learns the exit when a linked CLI comes up, and again when it goes', async (t) => {
  const page = await chrome.page(t);
  await page.init('() => { globalThis.sliccKernelDebug = true; }');
  await boot(page);
  await ready(page);
  await page.until(() => typeof globalThis.sliccKernelClient === 'function');
  await page.evaluate(async () => {
    const client = await globalThis.sliccKernelClient();
    globalThis.traitsSeen = [client.transport.traits.exit ?? null];
    client.onTraits((traits) => globalThis.traitsSeen.push(traits.exit ?? null));
  });
  assert.deepEqual(await page.evaluate(() => globalThis.traitsSeen), [null]);
  await page.evaluate(fakeNode, KEY);
  await page.until(() => globalThis.traitsSeen.at(-1)?.kind === 'local');
  assert.deepEqual(await page.evaluate(() => globalThis.traitsSeen.at(-1)), {
    kind: 'local',
    caps: ['net', 'http', 'ssh', 'ws', 'udp'],
  });
  await page.evaluate(() => document.querySelector('slicc-app').model.network.setExit(null));
  await page.until(() => globalThis.traitsSeen.at(-1) === null);
});
