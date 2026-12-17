import { createServer } from 'node:http';
import { after } from 'node:test';
import { devtools as boundPort, debuggerUrl, launch } from './chrome.mjs';
import { extensionOver } from './fake-extension.mjs';

const stand = createServer((req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  const pages = {
    '/plain': '<!doctype html><title>PLAIN-MARK</title><h1>Plain</h1>',
    '/vault': '<!doctype html><title>VAULT-MARK</title><h1>VAULT-BODY-MARK</h1>',
  };
  res.writeHead(pages[url.pathname] ? 200 : 404, { 'content-type': 'text/html' });
  res.end(pages[url.pathname] ?? 'missing');
});

await new Promise((resolve) => stand.listen(0, '127.0.0.1', resolve));

export const standPort = stand.address().port;

export const PLAIN = `http://localhost:${standPort}/plain`;

export const VAULT = `http://vault.sliccy.ai:${standPort}/vault`;

export const chrome = await launch({
  args: ['--host-resolver-rules=MAP vault.sliccy.ai 127.0.0.1'],
});

export const { port } = await boundPort(chrome);

const browserUrl = await debuggerUrl(port);

export const fakeExtension = extensionOver(browserUrl);

const direct = new WebSocket(browserUrl);

await new Promise((resolve, reject) => {
  direct.onopen = resolve;
  direct.onerror = reject;
});

const answers = new Map();

let calls = 0;

direct.onmessage = ({ data }) => {
  const message = JSON.parse(data);
  answers.get(message.id)?.(message);
  answers.delete(message.id);
};

export const cdp = (method, params = {}) =>
  new Promise((resolve, reject) => {
    calls += 1;
    answers.set(calls, (message) =>
      message.error ? reject(new Error(message.error.message)) : resolve(message.result)
    );
    direct.send(JSON.stringify({ id: calls, method, params }));
  });

after(() => {
  direct.close();
  chrome.close();
  stand.close();
});

export async function cdpNode({ key, name, mode, kind = 'cli', hello = {} }) {
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();
  const frame = (type, id, payload = new Uint8Array(0)) => {
    const bytes = typeof payload === 'string' ? encoder.encode(payload) : payload;
    const out = new Uint8Array(5 + bytes.length);
    out[0] = type;
    new DataView(out.buffer).setUint32(1, id);
    out.set(bytes, 5);
    return out;
  };
  const u32 = (n) => {
    const out = new Uint8Array(4);
    new DataView(out.buffer).setUint32(0, n);
    return out;
  };
  const certificate =
    mode === 'local'
      ? null
      : await RTCPeerConnection.generateCertificate({ name: 'ECDSA', namedCurve: 'P-256' });
  const node = { hello: null, streams: new Map(), next: 2, credit: true, pc: null, asked: [] };
  node.fingerprint = certificate
    ?.getFingerprints()
    .find((item) => item.algorithm === 'sha-256')
    ?.value.replaceAll(':', '')
    .toLowerCase();
  globalThis.cdpNodes ??= {};
  globalThis.cdpNodes[key] = node;
  const serve = (channel) => {
    channel.binaryType = 'arraybuffer';
    channel.onmessage = ({ data }) => {
      if (typeof data === 'string') {
        node.hello = JSON.parse(data);
        channel.send(
          JSON.stringify({
            v: 1,
            role: 'node',
            name,
            host: key,
            mode: mode === 'paired' ? 'local' : mode,
            caps: [],
            ...(kind === 'seven' ? { kind: 'seven' } : {}),
            ...hello,
          })
        );
        return;
      }
      const bytes = new Uint8Array(data);
      if (bytes[0] === 1) node.asked.push(JSON.parse(new TextDecoder().decode(bytes.slice(5))));
      node.streams.get(new DataView(bytes.buffer).getUint32(1))?.receive(bytes[0], bytes.slice(5));
    };
  };
  const peer = () => {
    node.pc = new RTCPeerConnection(certificate ? { certificates: [certificate] } : {});
    node.pc.ondatachannel = ({ channel }) => serve(channel);
    return node.pc;
  };
  node.open = async (meta = { kind: 'cdp' }) => {
    const id = node.next;
    node.next += 2;
    const channel = node.pc.createDataChannel('slicc.link.v1.stream', { ordered: true });
    serve(channel);
    await new Promise((resolve) => {
      channel.onopen = resolve;
    });
    const s = { id, channel, opened: null, reset: null, ended: false, waiters: [], calls: 0 };
    s.pending = new Uint8Array(0);
    s.messages = [];
    s.receive = (type, payload) => {
      if (type === 2) s.opened = JSON.parse(decoder.decode(payload) || '{}');
      else if (type === 5) s.reset = decoder.decode(payload);
      else if (type === 4) s.ended = true;
      else if (type === 3) {
        if (node.credit) channel.send(frame(6, id, u32(payload.length)));
        const merged = new Uint8Array(s.pending.length + payload.length);
        merged.set(s.pending);
        merged.set(payload, s.pending.length);
        s.pending = merged;
        for (;;) {
          if (s.pending.length < 4) break;
          const n = new DataView(s.pending.buffer, s.pending.byteOffset).getUint32(0);
          if (s.pending.length < 4 + n) break;
          s.messages.push(JSON.parse(decoder.decode(s.pending.subarray(4, 4 + n))));
          s.pending = s.pending.slice(4 + n);
        }
      }
      for (const wake of s.waiters.splice(0)) wake();
    };
    node.streams.set(id, s);
    channel.send(frame(1, id, JSON.stringify(meta)));
    return id;
  };
  node.wait = (id, check, ms = 30000) =>
    new Promise((resolve, reject) => {
      const s = node.streams.get(id);
      const timer = setTimeout(() => {
        const { opened, reset, ended } = s;
        reject(new Error(`stream ${id}: ${JSON.stringify({ opened, reset, ended })}`));
      }, ms);
      const look = () => {
        const found = check(s);
        if (found) {
          clearTimeout(timer);
          resolve(found);
        } else s.waiters.push(look);
      };
      look();
    });
  node.answer = (id) =>
    node.wait(id, (s) => (s.opened || s.reset) && { opened: s.opened, reset: s.reset });
  node.gone = (id) => node.wait(id, (s) => s.reset);
  node.ended = (id) => node.wait(id, (s) => s.ended);
  node.data = (id, bytes) => node.streams.get(id).channel.send(frame(3, id, bytes));
  node.send = (id, message) => {
    const body = encoder.encode(JSON.stringify(message));
    const out = new Uint8Array(4 + body.length);
    new DataView(out.buffer).setUint32(0, body.length);
    out.set(body, 4);
    node.data(id, out);
  };
  node.call = (id, method, params = {}, sessionId) => {
    const s = node.streams.get(id);
    s.calls += 1;
    const call = s.calls;
    node.send(id, { id: call, method, params, ...(sessionId ? { sessionId } : {}) });
    return node.wait(id, (state) => state.messages.find((m) => m.id === call));
  };
  node.end = (id) => node.streams.get(id).channel.send(frame(4, id));
  node.accept = async (sdp) => {
    const pc = peer();
    await pc.setRemoteDescription({ type: 'offer', sdp });
    await pc.setLocalDescription(await pc.createAnswer());
    if (pc.iceGatheringState !== 'complete')
      await new Promise((resolve) =>
        pc.addEventListener('icegatheringstatechange', () => {
          if (pc.iceGatheringState === 'complete') resolve();
        })
      );
    return pc.localDescription.sdp;
  };
  node.candidate = (candidate) => node.pc?.addIceCandidate(candidate).catch(() => {});
  if (mode !== 'local') return;
  const pc = peer();
  const nonce = `${key}-nonce`;
  pc.onicecandidate = ({ candidate }) =>
    globalThis.sliccLinkReceive(
      JSON.stringify({ t: 'candidate', nonce, candidate: candidate?.toJSON() ?? null })
    );
  globalThis.cdpSignals ??= new Map();
  globalThis.sliccLinkSend = (text) => {
    const message = JSON.parse(text);
    globalThis.cdpSignals.get(message.nonce)?.(message);
  };
  globalThis.cdpSignals.set(nonce, async (message) => {
    if (message.t === 'offer') {
      await pc.setRemoteDescription({ type: 'offer', sdp: message.sdp });
      await pc.setLocalDescription(await pc.createAnswer());
      globalThis.sliccLinkReceive(
        JSON.stringify({ t: 'answer', nonce, sdp: pc.localDescription.sdp })
      );
    } else if (message.t === 'candidate' && message.candidate) {
      await pc.addIceCandidate(message.candidate).catch(() => {});
    }
  });
  globalThis.sliccLinkReceive(JSON.stringify({ t: 'hello', v: 1, nonce, node: key }));
}

export const on = (page, key, method, ...args) =>
  page.evaluate(
    ([key, method, args]) => globalThis.cdpNodes[key][method](...args),
    [key, method, args]
  );

export const items = (page) =>
  page.evaluate(() =>
    document
      .querySelector('slicc-app')
      .model.live.items()
      .filter((item) => item.kind === 'cdp')
      .map(({ id, kind, label, what, asker, action }) => ({ id, kind, label, what, asker, action }))
  );

export async function join(page, hub, { key, name, controllerId, runtime, hello = {} }) {
  await page.evaluate(cdpNode, {
    key,
    name,
    mode: 'remote',
    hello,
    kind: runtime === 'slicc-seven/1' ? 'seven' : 'cli',
  });
  hub.send({
    type: 'follower.join_requested',
    trayId: 't1',
    controllerId,
    bootstrapId: `b-${controllerId}`,
    attempt: 1,
    runtime,
    iceServers: [],
  });
  const offer = await hub.next('bootstrap.offer');
  const sdp = await on(page, key, 'accept', offer.offer.sdp);
  hub.send({
    type: 'bootstrap.answer',
    trayId: 't1',
    controllerId,
    bootstrapId: `b-${controllerId}`,
    answer: { type: 'answer', sdp },
  });
  await page.within(60000, (key) => globalThis.cdpNodes[key].hello !== null, key);
  return page.evaluate(
    (name) =>
      document
        .querySelector('slicc-app')
        .model.network.status()
        .links.devices.find((item) => item.name === name && item.state === 'connected')?.id,
    name
  );
}
