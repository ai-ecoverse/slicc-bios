import assert from 'node:assert/strict';
import { createInterface } from 'node:readline';
import { test } from 'node:test';
import { boot, ready } from './bios.mjs';
import { attach } from './cli.mjs';
import { chrome, cli, kernelFile, linked, STAGES, shell } from './link-fixture.mjs';

const WS_SCRIPT = (port) =>
  [
    'exec 3<>/dev/tcp/127.0.0.1/3128',
    `printf 'GET http://ref-node.slicc.internal:${port}/ HTTP/1.1\\r\\nHost: ref-node.slicc.internal:${port}\\r\\nConnection: Upgrade\\r\\nUpgrade: websocket\\r\\nSec-WebSocket-Version: 13\\r\\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\\r\\nSec-WebSocket-Protocol: echo\\r\\n\\r\\n' >&3`,
    'sleep 1',
    'printf "$1" >&3',
    'sleep 1',
    'printf "$2" >&3',
    'timeout 8 cat <&3 | od -An -tx1 -v | tr -d " \\n"',
  ].join('\n');

const WEBSOCAT_S = 20;

const ECHO = 'wss://echo.sliccy.ai/';

async function installWebsocat(page) {
  const { offered } = await import('./catalog.mjs');
  await page.within(300000, () =>
    document
      .querySelector('slicc-app')
      .model.updates.packages()
      .some((item) => item.id === 'websocat' && item.state === 'available')
  );
  const result = await page.evaluate(() =>
    document
      .querySelector('slicc-app')
      .model.updates.actPackage('websocat', 'install')
      .then(
        () => 'ok',
        (error) => error.message
      )
  );
  assert.equal(result, 'ok');
  const row = await page.evaluate(() =>
    document
      .querySelector('slicc-app')
      .model.updates.packages()
      .find((item) => item.id === 'websocat')
  );
  assert.equal(row.version, await offered('@ai-ecoverse/wasix-websocat'));
}

async function websocat(page, url, name) {
  const message = `${name} says ${6 * 7}`;
  const started = Date.now();
  const { code, out } = await shell(
    page,
    `{ echo '${message}' | timeout ${WEBSOCAT_S} websocat ${url} 2> /home/${name}.err; }`,
    name,
    (WEBSOCAT_S + 40) * 1000
  );
  const err = (await kernelFile(page, `${name}.err`)).trim();
  return { code, out, err, message, ms: Date.now() - started };
}

function failure({ code, out, err, message }) {
  if (code === '0' && out === message) return null;
  const said = [err, out].filter(Boolean).join('\n') || '(nothing)';
  if (code === '124') return `no answer within ${WEBSOCAT_S} s, websocat said: ${said}`;
  if (code === '0') return `closed socket: no echo of ${JSON.stringify(message)}: ${said}`;
  const stage = STAGES.find(([, pattern]) => pattern.test(said))?.[0] ?? 'unknown stage';
  return `${stage} failed, exit ${code}, websocat said: ${said}`;
}

function refusedFast(result, what) {
  const seen = `${what}: ${JSON.stringify(result)}`;
  assert.notEqual(result.code, '0', seen);
  assert.notEqual(result.code, '124', seen);
  assert.ok(result.ms < 15000, seen);
  assert.match(`${result.err}\n${result.out}`, /ERROR|error/, seen);
}

test('the real slicc CLI carries a program WebSocket over the link: text, binary, a close from each end, and its policy', {
  skip: !cli,
}, async (t) => {
  const { WebSocketServer } = await import('ws');
  const echo = new WebSocketServer({
    host: '127.0.0.1',
    port: 0,
    handleProtocols: (set) => (set.has('echo') ? 'echo' : false),
  });
  echo.on('connection', (socket) =>
    socket.on('message', (data, binary) => {
      if (!binary && String(data) === 'bye') socket.close(4001, 'far end done');
      else socket.send(data, { binary });
    })
  );
  await new Promise((resolve) => echo.once('listening', resolve));
  t.after(() => echo.close());
  const { port } = echo.address();
  const page = await chrome.page(t);
  await boot(page);
  await ready(page);
  let current = null;
  await page.expose('sliccLinkSend', (message) =>
    current?.stdin.write(`${JSON.stringify(message)}\n`)
  );
  const relink = async (extra) => {
    const before = await linked(page);
    current?.kill();
    const node = attach(cli, ['--signal', 'stdio', '--name', 'ref-node', '--no-kernel', ...extra], {
      stdio: ['pipe', 'pipe', 'inherit'],
    });
    t.after(() => node.kill());
    current = node;
    createInterface({ input: node.stdout }).on('line', (line) =>
      page.evaluate((line) => globalThis.sliccLinkReceive(line), line).catch(() => {})
    );
    await page.until(
      (before) =>
        document
          .querySelector('slicc-app')
          .model.network.status()
          .links?.devices.some((d) => d.state === 'connected' && !before.includes(d.id)),
      before
    );
  };
  await relink([]);
  await page.evaluate(async (script) => {
    const home = await (await navigator.storage.getDirectory()).getDirectoryHandle('home');
    const writable = await (await home.getFileHandle('ws.sh', { create: true })).createWritable();
    await writable.write(script);
    await writable.close();
  }, WS_SCRIPT(port));
  const hex = (text) => Buffer.from(text).toString('hex');
  const echoed = await shell(
    page,
    String.raw`bash /home/ws.sh '\x81\x82\x00\x00\x00\x00hi\x82\x83\x00\x00\x00\x00\x01\x02\x03' '\x88\x82\x00\x00\x00\x00\x03\xe8'`,
    'ws-echo'
  );
  assert.ok(echoed.out.startsWith(hex('HTTP/1.1 101 Switching Protocols')), echoed.out);
  assert.ok(
    echoed.out.includes(hex('Sec-WebSocket-Protocol: echo').toLowerCase()) ||
      echoed.out.includes(hex('sec-websocket-protocol: echo')),
    echoed.out
  );
  assert.ok(echoed.out.includes(`8102${hex('hi')}`), echoed.out);
  assert.ok(echoed.out.includes('8203010203'), echoed.out);
  assert.ok(echoed.out.includes('880203e8'), echoed.out);
  const far = await shell(
    page,
    String.raw`bash /home/ws.sh '\x81\x83\x00\x00\x00\x00bye' ''`,
    'ws-far'
  );
  assert.ok(far.out.includes(`880e0fa1${hex('far end done')}`), far.out);
  await relink(['--deny', '127.0.0.1/32']);
  const denied = await shell(page, "bash /home/ws.sh '' ''", 'ws-denied');
  assert.ok(denied.out.startsWith(hex('HTTP/1.1 502')), denied.out);
  assert.ok(
    denied.out.includes(hex('EACCES')) || denied.out.includes(hex('policy')),
    Buffer.from(denied.out, 'hex').toString()
  );
});

test('the real slicc CLI as the exit for kernel websocat: ws:// to its loopback, wss://echo.sliccy.ai/ with the certificate chain checked, and refused under Directly', {
  skip: !cli,
}, async (t) => {
  const probe = await fetch(ECHO.replace('wss:', 'https:')).then(
    (response) => response.status,
    (error) => error.message
  );
  assert.equal(probe, 426, `${ECHO} isn't serving its echo yet (sliccy-ai#38): GET gave ${probe}`);
  const { WebSocketServer } = await import('ws');
  const echo = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  echo.on('connection', (socket) =>
    socket.on('message', (data, binary) => socket.send(data, { binary }))
  );
  await new Promise((resolve) => echo.once('listening', resolve));
  t.after(() => echo.close());
  const { port } = echo.address();
  const page = await chrome.page(t);
  await boot(page);
  await ready(page);
  await installWebsocat(page);
  const node = attach(cli, ['--signal', 'stdio', '--name', 'ref-node', '--no-kernel'], {
    stdio: ['pipe', 'pipe', 'inherit'],
  });
  t.after(() => node.kill());
  await page.expose('sliccLinkSend', (message) => node.stdin.write(`${JSON.stringify(message)}\n`));
  createInterface({ input: node.stdout }).on('line', (line) =>
    page.evaluate((line) => globalThis.sliccLinkReceive(line), line).catch(() => {})
  );
  await page.until(() =>
    document
      .querySelector('slicc-app')
      .model.network.status()
      .links?.devices.some((d) => d.state === 'connected')
  );
  const ws = await websocat(page, `ws://ref-node.slicc.internal:${port}/`, 'websocat-ws');
  assert.equal(failure(ws), null, "ws:// to the CLI's loopback");
  const wss = await websocat(page, ECHO, 'websocat-wss');
  assert.equal(failure(wss), null, `${ECHO} through the CLI exit, without -k`);
  await page.evaluate(() => document.querySelector('slicc-app').model.network.setExit(null));
  refusedFast(await websocat(page, ECHO, 'websocat-direct'), `${ECHO} under Directly`);
  refusedFast(
    await websocat(page, 'ws://203.0.113.9/', 'websocat-direct-address'),
    'ws://203.0.113.9/ under Directly'
  );
  assert.deepEqual(page.errors, []);
});

test('without an exit, kernel websocat to a host outside seven fails at once with a non-zero exit', async (t) => {
  const page = await chrome.page(t);
  await boot(page);
  await ready(page);
  await installWebsocat(page);
  assert.equal(
    await page.evaluate(
      () => document.querySelector('slicc-app').model.network.status().exit ?? null
    ),
    null
  );
  refusedFast(await websocat(page, 'ws://echo.sliccy.ai/', 'websocat-none'), 'a name');
  refusedFast(await websocat(page, 'ws://203.0.113.9/', 'websocat-none-address'), 'an address');
  assert.deepEqual(page.errors, []);
});
