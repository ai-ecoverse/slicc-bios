import { after } from 'node:test';
import { run } from './bios.mjs';
import { launch } from './chrome.mjs';
import { CLI } from './cli.mjs';

export const chrome = await launch();

after(() => chrome.close());

export const KEY = 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIGZha2Ugbm9kZSBob3N0IGtleSBmb3IgdGVzdHM=';

export function fakeNode(key, hello = {}, signal = {}) {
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
  const log = (globalThis.fakeNodeLog = []);
  const pc = new RTCPeerConnection();
  const answer = (channel, id, meta) => {
    log.push(meta);
    if (meta.kind === 'udp') {
      channel.send(frame(2, id, JSON.stringify({ localAddr: '0.0.0.0:4000' })));
      let buffer = new Uint8Array(0);
      return (type, payload) => {
        if (type !== 3) return;
        const credit = new Uint8Array(4);
        new DataView(credit.buffer).setUint32(0, payload.length);
        channel.send(frame(6, id, credit));
        const merged = new Uint8Array(buffer.length + payload.length);
        merged.set(buffer);
        merged.set(payload, buffer.length);
        buffer = merged;
        for (;;) {
          const view = new DataView(buffer.buffer, buffer.byteOffset);
          if (buffer.length < 3) return;
          const size = view.getUint16(1);
          if (buffer.length < 9 + size) return;
          const length = view.getUint32(5 + size);
          if (buffer.length < 9 + size + length) return;
          const record = buffer.slice(0, 9 + size + length);
          const host = decoder.decode(record.subarray(3, 3 + size));
          log.push({ udp: host, port: view.getUint16(3 + size) });
          buffer = buffer.slice(9 + size + length);
          if (host === '203.0.113.66') {
            const text = encoder.encode('EACCES: refused by the fake node');
            const refusal = new Uint8Array(9 + size + text.length);
            refusal.set(record.subarray(0, 5 + size));
            refusal[0] = 2;
            new DataView(refusal.buffer).setUint32(5 + size, text.length);
            refusal.set(text, 9 + size);
            channel.send(frame(3, id, refusal));
          } else channel.send(frame(3, id, record));
        }
      };
    }
    if (meta.kind === 'ws') {
      channel.send(frame(2, id, JSON.stringify({ protocol: '' })));
      const hello = encoder.encode(`ws hello ${meta.url}`);
      const record = new Uint8Array(5 + hello.length);
      record[0] = 1;
      new DataView(record.buffer).setUint32(1, hello.length);
      record.set(hello, 5);
      channel.send(frame(3, id, record));
      return (type, payload) => {
        if (type !== 3) return;
        const credit = new Uint8Array(4);
        new DataView(credit.buffer).setUint32(0, payload.length);
        channel.send(frame(6, id, credit));
        channel.send(frame(3, id, payload));
      };
    }
    if (meta.kind === 'resolve') {
      const addresses = meta.name === 'far.example' ? ['203.0.113.7'] : [];
      channel.send(frame(2, id, JSON.stringify({ addresses, ttl: 30 })));
      channel.send(frame(4, id));
      return null;
    }
    channel.send(
      frame(
        2,
        id,
        JSON.stringify({ localAddr: '10.9.8.7:4000', remoteAddr: `${meta.host}:${meta.port}` })
      )
    );
    const received = [];
    return (type, payload) => {
      if (type === 3) {
        received.push(...payload);
        const credit = new Uint8Array(4);
        new DataView(credit.buffer).setUint32(0, payload.length);
        channel.send(frame(6, id, credit));
      }
      const text = decoder.decode(new Uint8Array(received));
      const reply = (body) => {
        channel.send(frame(3, id, body));
        channel.send(frame(4, id));
      };
      if (meta.kind === 'tcp' && type === 3 && text.includes('\r\n\r\n')) {
        reply(
          `HTTP/1.0 200 OK\r\ncontent-type: text/plain\r\n\r\nraw ${meta.host}:${meta.port} ${text.split(' ')[1]}\n`
        );
      }
      if (meta.kind === 'http' && type === 4) {
        const size = new DataView(new Uint8Array(received).buffer).getUint32(0);
        const head = JSON.parse(decoder.decode(new Uint8Array(received.slice(4, 4 + size))));
        const body = encoder.encode(`http ${head.method} ${head.url}\n`);
        const top = encoder.encode(
          JSON.stringify({
            status: 200,
            statusText: 'OK',
            headers: [['content-type', 'text/plain']],
            url: head.url,
          })
        );
        const out = new Uint8Array(4 + top.length + body.length);
        new DataView(out.buffer).setUint32(0, top.length);
        out.set(top, 4);
        out.set(body, 4 + top.length);
        reply(out);
      }
    };
  };
  const serve = (channel) => {
    channel.binaryType = 'arraybuffer';
    const streams = new Map();
    channel.onmessage = ({ data }) => {
      if (typeof data === 'string') {
        log.push(JSON.parse(data));
        globalThis.fakeNodeOpen = (id, meta) => {
          streams.set(id, (type) => log.push({ answered: id, type }));
          channel.send(frame(1, id, JSON.stringify(meta)));
        };
        channel.send(
          JSON.stringify({
            v: 1,
            role: 'node',
            name: 'fake node',
            host: 'Fake-Node',
            mode: 'local',
            caps: ['net', 'http', 'ssh', 'ws', 'udp'],
            routes: { prefixes: [], exit: true },
            sshHostKey: key,
            ...hello,
          })
        );
        return;
      }
      const bytes = new Uint8Array(data);
      const id = new DataView(bytes.buffer).getUint32(1);
      const payload = bytes.subarray(5);
      if (bytes[0] === 1) streams.set(id, answer(channel, id, JSON.parse(decoder.decode(payload))));
      else streams.get(id)?.(bytes[0], payload.slice());
    };
  };
  pc.ondatachannel = ({ channel }) => serve(channel);
  const nonce = `test-nonce${signal.node ? `-${signal.node}` : ''}`;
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
  globalThis.sliccLinkReceive(JSON.stringify({ t: 'hello', v: 1, nonce, ...signal }));
}

export const kernelFile = (page, name) =>
  page.evaluate(async (name) => {
    const home = await (await navigator.storage.getDirectory()).getDirectoryHandle('home');
    const parts = name.split('/');
    let dir = home;
    for (const part of parts.slice(0, -1)) dir = await dir.getDirectoryHandle(part);
    return (await (await dir.getFileHandle(parts.at(-1))).getFile()).text();
  }, name);

export const knownHosts = (page, name) =>
  shell(
    page,
    'for i in $(seq 1 50); do [ -s /etc/ssh/ssh_known_hosts ] && break; sleep 0.2; done; cat /etc/ssh/ssh_known_hosts',
    `known-${name}`
  );

export const linked = (page) =>
  page.evaluate(() =>
    (document.querySelector('slicc-app').model.network.status().links?.devices ?? []).map(
      (d) => d.id
    )
  );

export async function shell(page, command, name, ms) {
  await run(page, `${command} > /home/${name}.txt 2>&1; echo $? > /home/${name}.done`);
  const wait = ms ? (fn, arg) => page.within(ms, fn, arg) : (fn, arg) => page.until(fn, arg);
  await wait(async (name) => {
    const home = await (await navigator.storage.getDirectory()).getDirectoryHandle('home');
    return home.getFileHandle(`${name}.done`).then(
      async (handle) => (await handle.getFile()).size > 0,
      () => false
    );
  }, name);
  return {
    code: (await kernelFile(page, `${name}.done`)).trim(),
    out: (await kernelFile(page, `${name}.txt`)).trim(),
  };
}

export const cli = CLI;

export const fixture = new URL('fixtures/httptest/', import.meta.url);

export const fakeRow = (page) =>
  page.evaluate(
    () =>
      document
        .querySelector('slicc-app')
        .model.network.status()
        .links?.devices.find((d) => d.state === 'connected') ?? null
  );

export async function cdpNode(page, version) {
  await page.evaluate(fakeNode, KEY, {
    caps: ['net', 'http', 'ssh', 'ws', 'udp', 'fs', 'cdp'],
    ...(version === undefined ? {} : { version }),
    browsers: [{ id: 'chrome', name: 'Chrome' }],
    mounts: [{ name: 'proj', capabilities: {} }],
  });
  await page.until(() =>
    document
      .querySelector('slicc-app')
      .model.network.status()
      .links?.devices.some((d) => d.state === 'connected' && d.folders?.length === 1)
  );
}

export const STAGES = [
  ['DNS', /resolv|lookup|getaddrinfo|name or service|no such host|os error 44|dns/i],
  ['TLS', /tls|certificate|rustls|webpki|UnknownIssuer|alert/i],
  ['closed socket', /reset|closed|broken pipe|eof|os error (15|64)\b/i],
  ['TCP connect', /connect|refused|unreachable|os error (14|23|40)\b/i],
  ['WebSocket upgrade', /upgrade|status|http/i],
];
