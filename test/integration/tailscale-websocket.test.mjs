import assert from 'node:assert/strict';
import { test } from 'node:test';
import { tailnetAvailable } from './tailnet.mjs';
import { curled, joinLocal, online, usable, WS_SCRIPT } from './tailscale-fixture.mjs';

const hex = (text) => Buffer.from(text).toString('hex');

const PLACEHOLDER = 'fnox_proxy_0123456789abcdef01234567';

async function joinForWebSockets(t) {
  const joined = await joinLocal(t, { handshakeMs: 5000 });
  const { tailnet, page } = joined;
  const began = Date.now();
  const reached = await curled(
    page,
    `--noproxy '*' --max-time 30 ${tailnet.peer.web}`,
    'ts-ws-peer'
  );
  console.log(JSON.stringify({ peerReached: reached.code, ms: Date.now() - began }));
  assert.equal(
    reached.code,
    '0',
    `the peer's web page over the tailnet, before any program WebSocket: curl exited ${reached.code}`
  );
  assert.match(reached.body, /hello from the local tailnet/);
  await page.evaluate(async (script) => {
    const home = await (await navigator.storage.getDirectory()).getDirectoryHandle('home');
    const writable = await (await home.getFileHandle('ws.sh', { create: true })).createWritable();
    await writable.write(script);
    await writable.close();
  }, WS_SCRIPT);
  return joined;
}

test('a program WebSocket goes through the Tailscale exit to a tailnet peer, a silent one times out, and a vault placeholder never leaves', {
  skip: !(tailnetAvailable && (usable || online)),
}, async (t) => {
  const { tailnet, page } = await joinForWebSockets(t);
  const ws = (name, ...args) =>
    curled(
      page,
      '',
      name,
      `bash /home/ws.sh ${args.map((arg) => `'${arg}'`).join(' ')} > /home/${name}.txt`
    );
  const echoed = await ws(
    'ts-ws-echo',
    tailnet.peer.ws,
    '',
    '',
    String.raw`\x81\x82\x00\x00\x00\x00hi\x82\x83\x00\x00\x00\x00\x01\x02\x03`,
    String.raw`\x88\x82\x00\x00\x00\x00\x03\xe8`,
    20
  );
  console.log(
    JSON.stringify({ wsEcho: Buffer.from(echoed.body, 'hex').toString('latin1').slice(0, 200) })
  );
  assert.ok(echoed.body.startsWith(hex('HTTP/1.1 101 Switching Protocols')), echoed.body);
  assert.ok(
    echoed.body.includes(hex('Sec-WebSocket-Protocol: echo')) ||
      echoed.body.includes(hex('sec-websocket-protocol: echo')),
    echoed.body
  );
  assert.ok(echoed.body.includes(`8102${hex('hi')}`), echoed.body);
  assert.ok(echoed.body.includes('8203010203'), echoed.body);
  assert.ok(echoed.body.includes('880203e8'), echoed.body);
  assert.equal(tailnet.peer.wsSeen.length, 1);

  const far = await ws(
    'ts-ws-far',
    tailnet.peer.ws,
    '',
    '',
    String.raw`\x81\x83\x00\x00\x00\x00bye`,
    '',
    20
  );
  assert.ok(far.body.includes(`880e0fa1${hex('far end done')}`), far.body);

  const began = Date.now();
  const silent = await ws('ts-ws-silent', tailnet.peer.silent, '', '', '', '', 25);
  const waited = Date.now() - began;
  const said = Buffer.from(silent.body, 'hex').toString('latin1');
  console.log(JSON.stringify({ wsSilent: said.split('\r\n')[0], waited }));
  assert.ok(said.startsWith('HTTP/1.1 502'), said);
  assert.match(said, /the WebSocket handshake got no answer in 5 s/);
  assert.ok(tailnet.peer.silentAccepted() >= 1, 'the handshake reached the silent peer');
  assert.ok(waited < 25000, `answered in ${waited} ms, before the 30 s default`);

  const before = tailnet.peer.wsSeen.length;
  for (const [name, path, header] of [
    ['ts-ws-sealed-url', `?key=${PLACEHOLDER}`, ''],
    ['ts-ws-sealed-header', '', `Authorization: Bearer ${PLACEHOLDER}\\r\\n`],
  ]) {
    const sealed = await ws(name, tailnet.peer.ws, path, header, '', '', 10);
    const answer = Buffer.from(sealed.body, 'hex').toString('latin1');
    console.log(JSON.stringify({ [name]: answer.split('\r\n')[0] }));
    assert.ok(answer.startsWith('HTTP/1.1 403'), answer);
    assert.match(answer, /sealed placeholder.*so it was not sent/);
  }
  assert.equal(tailnet.peer.wsSeen.length, before, 'no sealed handshake reached the peer');
  assert.equal(
    tailnet.peer.wsSeen.some((seen) => JSON.stringify(seen).includes('fnox_proxy_')),
    false
  );
});

test('after a program closes its WebSocket to a tailnet peer, the peer’s last message and its own close code still arrive (wasm-tailscale#18)', {
  skip: !(tailnetAvailable && (usable || online)),
}, async (t) => {
  const { tailnet, page } = await joinForWebSockets(t);
  const closed = await curled(
    page,
    '',
    'ts-ws-linger',
    `bash /home/ws.sh '${tailnet.peer.linger}' '' '' '${String.raw`\x88\x82\x00\x00\x00\x00\x03\xe8`}' '' 15 > /home/ts-ws-linger.txt`
  );
  const said = Buffer.from(closed.body, 'hex').toString('latin1');
  console.log(JSON.stringify({ wsLinger: closed.body.slice(-120) }));
  assert.ok(said.startsWith('HTTP/1.1 101 Switching Protocols'), said.slice(0, 200));
  assert.ok(closed.body.includes(`8110${hex('after your close')}`), closed.body);
  assert.ok(closed.body.includes(`880b0fa2${hex('peer done')}`), closed.body);
  assert.ok(!closed.body.includes('880203ee'), `a 1006 close: ${closed.body}`);
  assert.deepEqual(page.errors, []);
});
