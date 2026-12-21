import assert from 'node:assert/strict';
import { createServer, request } from 'node:http';
import { test } from 'node:test';
import { boot, ready } from './bios.mjs';
import { startHub } from './fake-hub.mjs';
import {
  block,
  blockText,
  chrome,
  cli,
  confirm,
  deviceIs,
  devices,
  enter,
  fragment,
  openNetwork,
  origin,
  pairArgs,
  pairing,
  press,
  rowOf,
  STEP,
  scratch,
  short,
  slicc,
} from './pair-fixture.mjs';
import { shoot } from './shots.mjs';

async function quiet(page) {
  await page.within(
    5 * STEP,
    () =>
      !document
        .querySelector('slicc-app')
        .model.updates.list()
        .some((item) => /^(queued|checking|downloading|linking)$/.test(item.state))
  );
}

async function reached(page, held) {
  let timer;
  const late = new Promise((resolve) => {
    timer = setTimeout(resolve, STEP, 'late');
  });
  const seen = await Promise.race([held.arrived.then(() => 'arrived'), late]);
  clearTimeout(timer);
  if (seen === 'late')
    assert.fail(
      `the pairing POST never reached the relay within ${STEP} ms: ${JSON.stringify(await pairing(page))}`
    );
}

async function relay(t, port) {
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  let arrive;
  const arrived = new Promise((resolve) => {
    arrive = resolve;
  });
  const server = createServer((incoming, outgoing) => {
    const chunks = [];
    incoming.on('data', (chunk) => chunks.push(chunk));
    incoming.on('end', async () => {
      if (incoming.method === 'POST') {
        arrive();
        await gate;
      }
      const forward = request(
        {
          host: '127.0.0.1',
          port,
          path: incoming.url,
          method: incoming.method,
          headers: { ...incoming.headers, host: `127.0.0.1:${port}` },
        },
        (answer) => {
          outgoing.writeHead(answer.statusCode, answer.headers);
          answer.pipe(outgoing);
        }
      );
      forward.on('error', () => outgoing.destroy());
      forward.end(Buffer.concat(chunks));
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => {
    release();
    server.closeAllConnections();
    server.close();
  });
  return { port: server.address().port, release, arrived };
}

test('a slicc that forgot this seven: its offline row says so, and pairing again clears it', {
  skip: !cli,
  timeout: 10 * 60 * 1000,
}, async (t) => {
  const home = await scratch(t, 'pair-forgot-');
  const env = { SLICC_LOOPBACK_PORTS: '17190-17190' };
  const page = await chrome.page(t);
  await boot(page);
  let node = slicc(t, pairArgs('quay-studio'), { home, env });
  const [port, , fp] = fragment(await node.url());
  assert.equal(await enter(page, node.urls[0]), null);
  await confirm(page);
  await deviceIs(page, fp, 'connected');
  await node.stop();
  const unpair = slicc(t, ['unpair', '--all'], { home });
  assert.equal(await unpair.exited, 0, unpair.said.join('\n'));
  assert.match(
    unpair.out.join('\n'),
    /^(?:forgot 1 paired sevens|paired SLICC instances forgotten: 1)$/
  );
  node = slicc(t, pairArgs('quay-studio'), { home, env });
  assert.equal(fragment(await node.url())[0], port);
  await page.within(
    STEP,
    (id) =>
      document
        .querySelector('slicc-app')
        .model.network.status()
        .links.devices.some((d) => d.id === id && d.note),
    fp
  );
  const row = (await devices(page)).find((d) => d.id === fp);
  assert.equal(row.state, 'offline');
  assert.equal(row.note, 'quay-studio no longer knows this SLICC. Pair it again.');
  await openNetwork(page);
  assert.deepEqual(await rowOf(page, fp), {
    state: 'offline',
    mode: 'local',
    kind: 'cli',
    switches: 0,
    note: 'Warning: quay-studio no longer knows this SLICC. Pair it again.',
  });
  await press(page, 'done-pairing');
  node.node.stdin.write('\n');
  assert.equal(await enter(page, await node.url(2)), null);
  await confirm(page);
  await deviceIs(page, fp, 'connected');
  assert.equal((await devices(page)).find((d) => d.id === fp).note, undefined);
  await page.until(
    (id) =>
      document
        .querySelector('slicc-app')
        .dock.content('network')
        .shadowRoot.querySelector(`li[data-device="${id}"]`)?.dataset.state === 'connected',
    fp
  );
  assert.equal((await rowOf(page, fp)).note, null);
  assert.deepEqual(page.errors, []);
});

test('the Link this computer block in each state, as the PM reviews it: start, a refused link, confirm, linking and linked with its row', {
  skip: !cli,
  timeout: 15 * 60 * 1000,
}, async (t) => {
  const hub = await startHub();
  t.after(() => hub.close());
  const home = await scratch(t, 'pair-shots-');
  const page = await chrome.page(t);
  await boot(page);
  await page.evaluate((url) => localStorage.setItem('slicc-os.tray-hub', url), hub.url);
  await page.reload();
  await ready(page);
  await page.until(() => document.querySelector('slicc-app').model.network.status().links?.joinUrl);
  const node = slicc(t, pairArgs('quay-studio'), { home });
  const url = await node.url();
  const [port, token, fp] = fragment(url);
  const view = { show: 'network', target: 'section[data-pairing]' };
  await quiet(page);
  await openNetwork(page);
  await block(page, 'idle');
  assert.match(
    await blockText(page),
    /^Link this computer Run slicc pair on this computer and paste the link it prints\./
  );
  await shoot(page, 'pairing-start', view);

  const wrong = `${origin}/#slicc-pair=${port}.${token.slice(0, -1)}${token.endsWith('A') ? 'B' : 'A'}.${fp}`;
  assert.equal(await enter(page, wrong), null);
  await confirm(page);
  await block(page, 'failed');
  await shoot(page, 'pairing-error', view);
  await press(page, 'dismiss-pairing');

  const held = await relay(t, Number(port));
  assert.equal(await enter(page, `${origin}/#slicc-pair=${held.port}.${token}.${fp}`), null);
  await block(page, 'confirm');
  await shoot(page, 'pairing-confirm', view);
  await confirm(page);
  await block(page, 'linking');
  await reached(page, held);
  assert.match(
    await blockText(page),
    new RegExp(`Linking SLICC on this computer \\(${short(fp)}\\)…`)
  );
  await shoot(page, 'pairing-waiting', view);
  assert.equal((await pairing(page)).state, 'linking', 'the shots of linking took too long');
  held.release();
  await block(page, 'linked');
  await deviceIs(page, fp, 'connected');
  await shoot(page, 'pairing-success', view);
  await shoot(page, 'pairing-device', { show: 'network', target: `li[data-device="${fp}"]` });
  assert.deepEqual(await rowOf(page, fp), {
    state: 'connected',
    mode: 'local',
    kind: 'cli',
    switches: 0,
    note: null,
  });
  assert.deepEqual(page.errors, []);
});
