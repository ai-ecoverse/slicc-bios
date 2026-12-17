import assert from 'node:assert/strict';
import { after } from 'node:test';
import { MARKER } from '../../src/seed/frames.js';
import { devtools, launch } from './chrome.mjs';
import { framedPages } from './page-frames.mjs';

export const chrome = await launch({ tools: false });

export const SEVEN = new URL(chrome.url).origin;

export const pages = await framedPages();

after(async () => {
  await pages.close();
  await chrome.close();
});

const header = (headers, wanted) =>
  headers
    .find(({ name }) => name.toLowerCase() === wanted)
    ?.value.trim()
    .toLowerCase();

async function ownSession(t, page) {
  const { browser } = await devtools(chrome);
  const socket = new WebSocket(browser);
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${browser} didn't open within 10 s`)), 10000);
    socket.onopen = () => {
      clearTimeout(timer);
      resolve();
    };
    socket.onerror = () => {
      clearTimeout(timer);
      reject(new Error(`${browser} refused the connection`));
    };
  });
  t.after(() => socket.close());
  const pending = new Map();
  const listeners = new Set();
  let next = 0;
  socket.onmessage = ({ data }) => {
    const message = JSON.parse(data);
    const waiting = pending.get(message.id);
    if (!waiting) {
      for (const listener of [...listeners]) listener(message);
      return;
    }
    pending.delete(message.id);
    if (message.error) waiting.reject(new Error(`${waiting.method}: ${message.error.message}`));
    else waiting.resolve(message.result);
  };
  const call = (method, params = {}, sessionId) =>
    new Promise((resolve, reject) => {
      const id = ++next;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`${method} got no answer within 30 s`));
      }, 30000);
      pending.set(id, {
        method,
        resolve: (value) => {
          clearTimeout(timer);
          resolve(value);
        },
        reject: (error) => {
          clearTimeout(timer);
          reject(error);
        },
      });
      socket.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
    });
  const href = await page.evaluate(() => location.href);
  const { targetInfos } = await call('Target.getTargets');
  const found = targetInfos.filter((info) => info.type === 'page' && info.url === href);
  assert.equal(found.length, 1, `one tab shows ${href}`);
  const { sessionId } = await call('Target.attachToTarget', {
    targetId: found[0].targetId,
    flatten: true,
  });
  return {
    id: sessionId,
    send: (method, params) => call(method, params, sessionId),
    on(listener) {
      const heard = (message) => {
        if (message.sessionId === sessionId) listener(message);
      };
      listeners.add(heard);
      return () => listeners.delete(heard);
    },
  };
}

export async function liftLikeTheCli(t, page, { isolation }) {
  const session = await ownSession(t, page);
  const lifted = [];
  const unisolated = (headers) =>
    isolation &&
    !(
      ['credentialless', 'require-corp'].includes(
        header(headers, 'cross-origin-embedder-policy')
      ) && header(headers, 'cross-origin-resource-policy') === 'cross-origin'
    );
  const blocking = (headers) =>
    headers.some(
      ({ name, value }) =>
        name.toLowerCase() === 'x-frame-options' ||
        (name.toLowerCase() === 'content-security-policy' && /frame-ancestors/i.test(value))
    );
  const dropped = ['x-frame-options', 'content-encoding', 'content-length'];
  const lift = (headers) => [
    ...headers.flatMap(({ name, value }) => {
      const lower = name.toLowerCase();
      if (dropped.includes(lower)) return [];
      if (isolation && lower.startsWith('cross-origin-')) return [];
      if (lower !== 'content-security-policy') return [{ name, value }];
      const kept = value
        .split(';')
        .map((directive) => directive.trim())
        .filter((directive) => directive && !/^frame-ancestors\b/i.test(directive))
        .join('; ');
      return kept ? [{ name, value: kept }] : [];
    }),
    ...(isolation
      ? [
          { name: 'Cross-Origin-Embedder-Policy', value: 'credentialless' },
          { name: 'Cross-Origin-Resource-Policy', value: 'cross-origin' },
        ]
      : []),
  ];
  const marked = async (frameId) => {
    const owner = await session.send('DOM.getFrameOwner', { frameId }).catch(() => null);
    if (!owner?.backendNodeId) return false;
    const { node } = await session.send('DOM.describeNode', { backendNodeId: owner.backendNodeId });
    const names = (node.attributes ?? []).filter((_, at) => at % 2 === 0);
    return node.nodeName === 'IFRAME' && names.includes(MARKER);
  };
  const stop = session.on(async ({ method, params }) => {
    if (method !== 'Fetch.requestPaused') return;
    const { requestId } = params;
    try {
      const headers = params.responseHeaders ?? [];
      const due = blocking(headers) || unisolated(headers);
      if (!due || !(await marked(params.frameId)))
        return await session.send('Fetch.continueRequest', { requestId });
      const { body, base64Encoded } = await session.send('Fetch.getResponseBody', { requestId });
      lifted.push(new URL(params.request.url).searchParams.get('name'));
      await session.send('Fetch.fulfillRequest', {
        requestId,
        responseCode: params.responseStatusCode,
        responseHeaders: lift(headers),
        body: base64Encoded ? body : Buffer.from(body).toString('base64'),
      });
    } catch {
      await session.send('Fetch.continueRequest', { requestId }).catch(() => undefined);
    }
  });
  t.after(() => stop());
  await session.send('DOM.enable');
  await session.send('Fetch.enable', {
    patterns: [{ resourceType: 'Document', requestStage: 'Response' }],
  });
  return lifted;
}

function fakeCli(caps, version) {
  const peer = new RTCPeerConnection();
  const nonce = crypto.randomUUID();
  globalThis.sliccLinkSend = async (text) => {
    const message = JSON.parse(text);
    if (message.nonce !== nonce) return;
    if (message.t === 'offer') {
      await peer.setRemoteDescription({ type: 'offer', sdp: message.sdp });
      await peer.setLocalDescription(await peer.createAnswer());
      globalThis.sliccLinkReceive(
        JSON.stringify({ t: 'answer', nonce, sdp: peer.localDescription.sdp })
      );
    } else if (message.t === 'candidate' && message.candidate) {
      await peer.addIceCandidate(message.candidate).catch(() => undefined);
    }
  };
  peer.ondatachannel = ({ channel }) => {
    if (channel.label !== 'slicc.link.v1') return;
    channel.onmessage = ({ data }) => {
      if (typeof data !== 'string') return;
      channel.send(
        JSON.stringify({
          v: 1,
          role: 'node',
          name: 'fake cli',
          host: 'Fake-Cli',
          mode: 'local',
          version,
          caps,
          routes: { prefixes: [], exit: false },
        })
      );
    };
  };
  peer.onicecandidate = ({ candidate }) =>
    globalThis.sliccLinkReceive(
      JSON.stringify({ t: 'candidate', nonce, candidate: candidate?.toJSON() ?? null })
    );
  globalThis.fakeCliPeer = peer;
  globalThis.sliccLinkReceive(JSON.stringify({ t: 'hello', v: 1, nonce, node: 'fake-cli' }));
}

export async function linkCli(page, caps, version = '1.90.7') {
  await page.evaluate(fakeCli, caps, version);
  await page.until(() =>
    (document.querySelector('slicc-app').model.network.status().links?.devices ?? []).some(
      (device) => device.name === 'fake cli' && device.state === 'connected'
    )
  );
}
