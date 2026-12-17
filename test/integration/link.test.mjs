import assert from 'node:assert/strict';
import { test } from 'node:test';
import { boot, ready } from './bios.mjs';
import { chrome, fakeNode, KEY, knownHosts, shell } from './link-fixture.mjs';

function earlyNode() {
  const encoder = new TextEncoder();
  const frame = (type, id, text) => {
    const bytes = encoder.encode(text);
    const out = new Uint8Array(5 + bytes.length);
    out[0] = type;
    new DataView(out.buffer).setUint32(1, id);
    out.set(bytes, 5);
    return out;
  };
  const log = (globalThis.earlyLog = []);
  const pc = new RTCPeerConnection();
  pc.ondatachannel = ({ channel: control }) => {
    control.onclose = () => log.push('closed');
    control.onmessage = ({ data }) => {
      if (typeof data !== 'string') return;
      log.push(JSON.parse(data).role);
      const stream = pc.createDataChannel('slicc.link.v1.stream', { ordered: true });
      stream.binaryType = 'arraybuffer';
      stream.onmessage = ({ data }) => {
        const bytes = new Uint8Array(data);
        log.push([bytes[0], new DataView(bytes.buffer).getUint32(1)]);
      };
      stream.onopen = () => {
        stream.bufferedAmountLowThreshold = 0;
        stream.onbufferedamountlow = () => {
          stream.onbufferedamountlow = null;
          log.push('hello sent');
          control.send(
            JSON.stringify({
              v: 1,
              role: 'node',
              name: 'early node',
              host: 'Early-Node',
              mode: 'local',
              caps: ['fs'],
            })
          );
        };
        stream.send(
          frame(
            1,
            2,
            JSON.stringify({
              kind: 'mounts',
              mounts: [{ name: 'early', readonly: true, capabilities: {} }],
            })
          )
        );
        log.push('open sent');
      };
    };
  };
  const nonce = 'early-nonce';
  pc.onicecandidate = ({ candidate }) =>
    globalThis.sliccLinkReceive(
      JSON.stringify({ t: 'candidate', nonce, candidate: candidate?.toJSON() ?? null })
    );
  globalThis.sliccLinkSend = async (text) => {
    const message = JSON.parse(text);
    if (message.nonce !== nonce) return;
    if (message.t === 'offer') {
      await pc.setRemoteDescription({ type: 'offer', sdp: message.sdp });
      await pc.setLocalDescription(await pc.createAnswer());
      globalThis.sliccLinkReceive(
        JSON.stringify({ t: 'answer', nonce, sdp: pc.localDescription.sdp })
      );
    } else if (message.t === 'candidate' && message.candidate) {
      await pc.addIceCandidate(message.candidate).catch(() => {});
    }
  };
  globalThis.sliccLinkReceive(JSON.stringify({ t: 'hello', v: 1, nonce }));
}

test('a linked node over real WebRTC: its name, raw TCP and HTTP to its loopback, its host key, as the automatic exit until Directly, and as the chosen exit, kept across a reload', async (t) => {
  const page = await chrome.page(t);
  await boot(page);
  await ready(page);
  await page.evaluate(fakeNode, KEY);
  await page.until(() => globalThis.fakeNodeLog?.some((m) => m.role === 'page'));
  const hello = await page.evaluate(() => globalThis.fakeNodeLog.find((m) => m.role === 'page'));
  assert.deepEqual(
    { ...hello, name: hello.name.replace(/ on .*/, '') },
    {
      v: 1,
      role: 'page',
      name: 'SLICC',
      mode: 'local',
      caps: ['kernel-in', 'browsers', 'mounts', 'agent', 'cdp-in'],
    }
  );
  assert.match(hello.name, /^SLICC on (localhost|127\.0\.0\.1):\d+$/);
  assert.deepEqual(await knownHosts(page, 'fake'), {
    code: '0',
    out: `fake-node.slicc.internal,198.18.57.11 ${KEY}`,
  });

  const raw = await shell(
    page,
    "curl -s --noproxy '*' http://fake-node.slicc.internal:8080/raw",
    'link-raw'
  );
  assert.deepEqual(raw, { code: '0', out: 'raw 127.0.0.1:8080 /raw' });
  const http = await shell(page, 'curl -s http://fake-node.slicc.internal:8081/x', 'link-http');
  assert.deepEqual(http, { code: '0', out: 'http GET http://127.0.0.1:8081/x' });
  const kinds = await page.evaluate(() =>
    globalThis.fakeNodeLog.filter((m) => m.kind).map((m) => m.kind)
  );
  assert.ok(kinds.includes('tcp'), JSON.stringify(kinds));
  assert.ok(kinds.includes('http'), JSON.stringify(kinds));
  const network = () =>
    page.evaluate(() => {
      const { exit, links } = document.querySelector('slicc-app').model.network.status();
      return {
        exit,
        devices: links?.devices.map((d) => [d.id, d.host, d.state, d.exit, d.offers.join()]),
      };
    });
  assert.deepEqual(await network(), {
    exit: { kind: 'link', id: 'local' },
    devices: [['local', 'fake-node.slicc.internal', 'connected', true, 'net,http,ssh']],
  });
  const automatic = await shell(
    page,
    "curl -s --noproxy '*' --max-time 10 http://far.example/automatic",
    'link-automatic'
  );
  assert.deepEqual(automatic, { code: '0', out: 'raw 203.0.113.7:80 /automatic' });
  const upgraded = await shell(
    page,
    "curl -s -i -N --noproxy '' --max-time 4 -H 'Connection: Upgrade' -H 'Upgrade: websocket' -H 'Sec-WebSocket-Version: 13' -H 'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==' http://far.example/ws | tr -d '\\000-\\010\\016-\\037\\200-\\377'",
    'link-ws'
  );
  assert.match(upgraded.out, /^HTTP\/1\.1 101 Switching Protocols/, upgraded.out);
  assert.match(upgraded.out, /ws hello ws:\/\/far\.example\/ws/, upgraded.out);
  assert.ok(
    await page.evaluate(() =>
      globalThis.fakeNodeLog.some((m) => m.kind === 'ws' && m.url === 'ws://far.example/ws')
    )
  );
  await page.evaluate(() => document.querySelector('slicc-app').model.network.setExit(null));
  assert.equal((await network()).exit, null);
  const before = await page.evaluate(() => globalThis.fakeNodeLog.length);
  const far = await shell(
    page,
    "curl -s --noproxy '*' --max-time 5 http://far.example/",
    'link-far'
  );
  assert.notEqual(far.code, '0');
  assert.equal(
    await page.evaluate(
      (from) =>
        globalThis.fakeNodeLog
          .slice(from)
          .some((m) => m.kind === 'resolve' || m.host === '203.0.113.7'),
      before
    ),
    false
  );
  await page.evaluate(() =>
    document.querySelector('slicc-app').model.network.setExit({ kind: 'link', id: 'local' })
  );
  assert.deepEqual((await network()).exit, { kind: 'link', id: 'local' });
  const through = await shell(
    page,
    "curl -s --noproxy '*' --max-time 10 http://far.example/far",
    'link-exit'
  );
  assert.deepEqual(through, { code: '0', out: 'raw 203.0.113.7:80 /far' });
  await page.reload();
  await ready(page);
  assert.deepEqual(await network(), { exit: null, devices: [] });
  assert.equal(await page.evaluate(() => localStorage.getItem('slicc-os.exit')), 'link:local');
  const gone = await shell(
    page,
    "curl -s --noproxy '*' --max-time 5 http://far.example/far",
    'link-gone'
  );
  assert.notEqual(gone.code, '0');
  await page.evaluate(() => document.querySelector('slicc-app').model.network.setExit(null));
  assert.equal((await network()).exit, null);
});

test('after a restart the chosen exit is used again when it is linked, and until then the next best one carries internet traffic instead of none', async (t) => {
  const page = await chrome.page(t);
  await boot(page);
  await ready(page);
  const network = () =>
    page.evaluate(() => {
      const { exit, links } = document.querySelector('slicc-app').model.network.status();
      return {
        exit,
        connected: (links?.devices ?? []).filter((d) => d.state === 'connected').map((d) => d.id),
      };
    });
  const link = async (node) => {
    await page.evaluate(fakeNode, KEY, { host: `Node-${node}` }, { node });
    await page.until(
      (id) =>
        document
          .querySelector('slicc-app')
          .model.network.status()
          .links?.devices.some((d) => d.id === id && d.state === 'connected'),
      `local:${node}`
    );
    return page.evaluate(() => {
      globalThis.nodeLogs = [...(globalThis.nodeLogs ?? []), globalThis.fakeNodeLog];
      return globalThis.nodeLogs.length - 1;
    });
  };
  const carried = (from) =>
    page.evaluate(
      (from) =>
        globalThis.nodeLogs.map((log, i) =>
          log.slice(from[i] ?? 0).some((m) => m.host === '203.0.113.7')
        ),
      from
    );
  const marks = () => page.evaluate(() => globalThis.nodeLogs.map((log) => log.length));
  const far = (name) =>
    shell(page, `curl -s --noproxy '*' --max-time 10 http://far.example/${name}`, `far-${name}`);

  await link('one');
  await page.evaluate(() =>
    document.querySelector('slicc-app').model.network.setExit({ kind: 'link', id: 'local:one' })
  );
  await page.reload();
  await ready(page);
  assert.equal(await page.evaluate(() => localStorage.getItem('slicc-os.exit')), 'link:local:one');

  await link('two');
  assert.deepEqual(await network(), {
    exit: { kind: 'link', id: 'local:two' },
    connected: ['local:two'],
  });
  assert.deepEqual(await far('next'), { code: '0', out: 'raw 203.0.113.7:80 /next' });

  const two = await marks();
  await link('one');
  assert.deepEqual(await network(), {
    exit: { kind: 'link', id: 'local:one' },
    connected: ['local:two', 'local:one'],
  });
  assert.deepEqual(await far('chosen'), { code: '0', out: 'raw 203.0.113.7:80 /chosen' });
  assert.deepEqual(await carried(two), [false, true]);
  assert.equal(await page.evaluate(() => localStorage.getItem('slicc-os.exit')), 'link:local:one');
});

test('a node whose OPEN on a stream channel overtakes its HELLO stays linked, and the OPEN is answered once the HELLO arrives', async (t) => {
  const page = await chrome.page(t);
  await boot(page);
  await ready(page);
  await page.evaluate(earlyNode);
  await page.until(() =>
    globalThis.earlyLog.some(
      (entry) => entry === 'closed' || (Array.isArray(entry) && entry[0] === 4)
    )
  );
  assert.deepEqual(await page.evaluate(() => globalThis.earlyLog), [
    'page',
    'open sent',
    'hello sent',
    [2, 2],
    [4, 2],
  ]);
  await page.until(
    () =>
      document.querySelector('slicc-app').model.network.status().links?.devices[0]?.folders
        ?.length === 1
  );
  const [row] = await page.evaluate(
    () => document.querySelector('slicc-app').model.network.status().links.devices
  );
  assert.equal(row.state, 'connected');
  assert.deepEqual(row.folders, [{ name: 'early', source: 'early-node/early', readonly: true }]);
  assert.ok(!(await page.evaluate(() => globalThis.earlyLog.includes('closed'))));
});
