import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import {
  BAD_PAGE,
  LICK,
  MARKER,
  NO_HOST,
  OLD_CLI,
  OLD_EXTENSION,
  PROTECTED_PAGE,
} from '../../src/seed/frames.js';
import { boot } from './bios.mjs';
import { devtools, launch } from './chrome.mjs';
import {
  attached,
  closeFrame,
  fakeExtension,
  framebusters,
  framedPages,
  LAX_COOKIE,
  mountSprinkle,
  NONE_COOKIE,
  openFrame,
  pin,
  plainFrame,
  SIGNED_IN,
  SIGNED_OUT,
  signIn,
  sprinkleSays,
} from './page-frames.mjs';

const chrome = await launch({ tools: false });
const SEVEN = new URL(chrome.url).origin;
const pages = await framedPages();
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

async function liftLikeTheCli(t, page, { isolation }) {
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

async function linkCli(page, caps, version = '1.90.7') {
  await page.evaluate(fakeCli, caps, version);
  await page.until(() =>
    (document.querySelector('slicc-app').model.network.status().links?.devices ?? []).some(
      (device) => device.name === 'fake cli' && device.state === 'connected'
    )
  );
}

test('slicc CLI 1.90.7 mode: a sprinkle frames a page that refuses framing, signed in, only its registered frame is marked for the CLI, the page reaches SLICC only with annotations, and close or the CLI link dropping drops the mark', async (t) => {
  const page = await chrome.page(t);
  await boot(page);
  await signIn(page, pages.signInUrl);
  const session = await attached(t, chrome.cdp, page);
  const lifted = await liftLikeTheCli(t, page, { isolation: true });
  await session.send('Page.enable');
  const { frameTree } = await session.send('Page.getFrameTree');
  const navigations = [];
  const stopNavigations = chrome.cdp.on(({ method, params, sessionId }) => {
    if (sessionId !== session.id || params?.frameId !== frameTree.frame.id) return;
    if (method === 'Page.frameRequestedNavigation' || method === 'Page.frameStartedNavigating')
      navigations.push(params.url);
  });
  t.after(() => stopNavigations());
  await linkCli(page, ['net', 'framebuster']);
  const run = await mountSprinkle(page);
  await page.evaluate((origin) => {
    globalThis.sevenMarker = 'still here';
    globalThis.heardBySeven = [];
    const record = (phase) => (event) => {
      if (event.origin !== origin) return;
      globalThis.heardBySeven.push(`${phase} ${String(event.data?.type ?? typeof event.data)}`);
    };
    addEventListener('message', record('capture'), true);
    addEventListener('message', record('bubble'));
  }, pages.origin);
  const tabs = async () =>
    (await chrome.cdp.send('Target.getTargets')).targetInfos.filter((info) => info.type === 'page')
      .length;
  const before = await tabs();

  const sent = [pin('a1', 'The time is wrong')];
  const url = pages.refuses('framed', { attack: JSON.stringify(sent), seven: SEVEN });
  const id = await run(openFrame(url));
  assert.match(String(id), /^frame-/);
  const [load] = await pages.reported('framed', 'load');
  const sevenFrames = await page.evaluate(() => window.frames.length);
  assert.deepEqual(load, {
    kind: 'load',
    origin: pages.origin,
    who: SIGNED_IN,
    cookies: [NONE_COOKIE],
    frames: sevenFrames,
    parentDocument: { error: 'SecurityError' },
    topDocument: { error: 'SecurityError' },
  });
  await t.test(
    'a SameSite=None; Secure cookie reaches the framed page, which renders signed in',
    () => {
      assert.equal(load.who, SIGNED_IN);
      assert.ok(pages.sent('framed')[0].includes(NONE_COOKIE));
    }
  );
  await t.test(
    'a SameSite=Lax cookie is not sent to the cross-site frame, to the server or to its script',
    () => {
      assert.deepEqual(pages.sent('framed'), [[NONE_COOKIE]]);
      assert.ok(!load.cookies.includes(LAX_COOKIE));
    }
  );
  assert.deepEqual(lifted, ['framed']);
  const [frame, ...others] = await framebusters(session);
  assert.deepEqual(others, []);
  assert.equal(frame[MARKER], '');
  assert.equal(frame.credentialless, undefined);
  assert.equal(frame.sandbox, 'allow-scripts allow-same-origin allow-forms');
  assert.equal(frame.src, url);

  await sprinkleSays(page, 'return got.length', (value) => value === 1);
  const [attack] = await pages.reported('framed', 'attack');
  assert.deepEqual(await run('return { got, shut, strangers };'), {
    got: [{ frame: id, annotations: sent }],
    shut: [],
    strangers: [],
  });
  assert.deepEqual(await page.evaluate(() => globalThis.heardBySeven), []);
  assert.deepEqual(await page.evaluate(() => globalThis.frameLicks), []);
  assert.deepEqual(
    { popup: attack.popup, frames: attack.frames },
    { popup: { value: true }, frames: sevenFrames }
  );
  assert.deepEqual(
    await page.evaluate(() => ({ path: location.pathname, marker: globalThis.sevenMarker })),
    { path: '/os/', marker: 'still here' }
  );
  assert.deepEqual(navigations, [], `the page asked to navigate seven: ${JSON.stringify(attack)}`);
  assert.equal(await tabs(), before);

  await page.evaluate(plainFrame, pages.refuses('plain'));
  await page.evaluate(plainFrame, pages.plain('control'));
  assert.deepEqual(
    { plain: pages.loads('plain'), control: pages.loads('control') },
    { plain: 0, control: 1 },
    "an unmarked frame keeps the page's refusal"
  );
  assert.deepEqual(pages.sent('control'), [[]], 'a credentialless frame sends no cookie');
  assert.ok(!lifted.includes('plain'), `lifted ${JSON.stringify(lifted)}`);

  await run(closeFrame(id));
  assert.deepEqual(await framebusters(session), []);
  assert.match(String(await run(openFrame(pages.refuses('again')))), /^frame-/);
  await pages.reported('again', 'load');
  assert.equal((await framebusters(session))[0]?.[MARKER], '');
  await page.evaluate(() => globalThis.review.remove());
  assert.deepEqual(await framebusters(session), []);

  const dropped = await mountSprinkle(page);
  const kept = await dropped(openFrame(pages.refuses('dropped')));
  await pages.reported('dropped', 'load');
  assert.equal((await framebusters(session))[0]?.[MARKER], '');
  await page.evaluate(() => globalThis.fakeCliPeer.close());
  await sprinkleSays(page, 'return shut', (value) => value?.length === 1);
  assert.deepEqual(await dropped('return shut;'), [kept]);
  assert.deepEqual(await framebusters(session), []);
  assert.deepEqual(await dropped(openFrame(pages.refuses('unlinked'))), { error: NO_HOST });
  assert.equal(pages.loads('unlinked'), 0);

  const other = await page.tab();
  await boot(other);
  const elsewhere = await mountSprinkle(other);
  assert.deepEqual(await elsewhere(openFrame(pages.refuses('elsewhere'))), { error: NO_HOST });
  assert.equal(pages.loads('elsewhere'), 0);
  assert.deepEqual(lifted, ['framed', 'again', 'dropped']);
});

test("slicc-extension 7.19.1 mode: the registered frame loads the extension's marked src as a plain, signed-in frame, each annotation batch becomes one lick and reaches the sprinkle, and close or a lost rule releases the registration", async (t) => {
  const page = await chrome.page(t);
  await boot(page);
  await signIn(page, pages.signInUrl);
  const session = await attached(t, chrome.cdp, page);
  await page.evaluate(fakeExtension, '7.19.1');
  const run = await mountSprinkle(page);
  const url = pages.isolated('extension');
  const id = await run(openFrame(url));
  const [load] = await pages.reported('extension', 'load');
  assert.deepEqual(
    { who: load.who, cookies: load.cookies },
    { who: SIGNED_IN, cookies: [NONE_COOKIE] }
  );
  const [registered] = await page.evaluate(() =>
    globalThis.fakeFrames.map(({ url, options, src, closes }) => ({ url, options, src, closes }))
  );
  assert.deepEqual(
    { url: registered.url, options: registered.options, closes: registered.closes },
    { url, options: { scope: 'tab' }, closes: 0 }
  );
  assert.match(registered.src, /#:~:slicc-framebuster=[0-9a-f-]{36}$/);
  const [frame, ...others] = await framebusters(session);
  assert.deepEqual(others, []);
  assert.equal(frame.src, registered.src);
  assert.equal(frame.credentialless, undefined);
  assert.equal(frame[MARKER], '');

  const good = pin('e1', 'Wrong harbour');
  const documents = [{ url, origin: pages.origin }];
  await page.evaluate(
    (batch) => {
      globalThis.fakeFrames[0].emit({ kind: 'mode', active: true });
      globalThis.fakeFrames[0].emit(batch);
    },
    { kind: 'batch', documents, annotations: [good, { id: 'no-kind' }, 'text'] }
  );
  await sprinkleSays(page, 'return got.length', (value) => value === 1);
  assert.deepEqual(await run('return got;'), [{ frame: id, annotations: [good] }]);
  assert.deepEqual(await page.evaluate(() => globalThis.frameLicks), [
    {
      id: 'review',
      payload: { action: LICK, data: { frame: id, url, documents, annotations: [good] } },
    },
  ]);

  await run(closeFrame(id));
  await page.until(() => globalThis.fakeFrames[0].closes === 1);
  assert.equal(await page.evaluate(() => globalThis.fakeFrames[0].listening()), 0);
  await page.evaluate((batch) => globalThis.fakeFrames[0].emit(batch), {
    kind: 'batch',
    documents,
    annotations: [good],
  });
  assert.equal((await page.evaluate(() => globalThis.frameLicks)).length, 1);
  assert.deepEqual(await framebusters(session), []);

  const lost = await run(openFrame(pages.isolated('lost')));
  await pages.reported('lost', 'load');
  await page.evaluate(() => globalThis.fakeFrames[1].end());
  await sprinkleSays(page, 'return shut', (value) => value?.length === 1);
  assert.deepEqual(await run('return shut;'), [lost]);
  assert.deepEqual(await framebusters(session), []);
  assert.equal(await page.evaluate(() => globalThis.fakeFrames[1].closes), 1);
});

test('without a host that lifts framing headers, frameOpen rejects with a typed error that names the update, and protected or malformed pages are refused', async (t) => {
  const page = await chrome.page(t);
  await boot(page);
  const session = await attached(t, chrome.cdp, page);
  const run = await mountSprinkle(page);
  assert.deepEqual(await run(openFrame(pages.refuses('none'))), { error: NO_HOST });
  const direct = await page.evaluate(async (url) => {
    const port = document.querySelector('slicc-app').model.sprinkles;
    try {
      await port.frameOpen('review', {
        frame: 'frame-direct',
        url,
        name: `slicc-framebuster-${crypto.randomUUID()}`,
      });
      return 'opened';
    } catch (error) {
      return { name: error.name, code: error.code, message: error.message };
    }
  }, pages.refuses('direct'));
  assert.deepEqual(direct, { name: 'FrameUnsupportedError', code: 'ENOTSUP', message: NO_HOST });

  await page.evaluate(() => {
    Object.defineProperty(globalThis, 'sliccExtension', {
      configurable: true,
      writable: true,
      value: Object.freeze({ version: '7.17.10' }),
    });
  });
  assert.deepEqual(await run(openFrame(pages.refuses('old-extension'))), {
    error: OLD_EXTENSION,
  });
  await page.evaluate(() => delete globalThis.sliccExtension);

  await linkCli(page, ['net', 'http']);
  assert.deepEqual(await run(openFrame(pages.refuses('old-cli'))), { error: OLD_CLI });
  assert.deepEqual(await run(openFrame('https://www.sliccy.ai/')), { error: PROTECTED_PAGE });
  assert.deepEqual(await run(openFrame('https://vault.sliccy.ai/')), { error: PROTECTED_PAGE });
  const malformed = await page.evaluate(async () => {
    const port = document.querySelector('slicc-app').model.sprinkles;
    try {
      await port.frameOpen('review', {
        frame: 'f',
        url: 'ftp://files.example/',
        name: 'slicc-framebuster-x',
      });
      return 'opened';
    } catch (error) {
      return error.message;
    }
  });
  assert.equal(malformed, BAD_PAGE);
  assert.deepEqual(await framebusters(session), []);
  for (const name of ['none', 'direct', 'old-extension', 'old-cli'])
    assert.equal(pages.loads(name), 0, name);
});

test("older hosts, without seven's isolation headers: frameOpen asks for a credentialless frame, so a page that refuses framing still loads, signed out", async (t) => {
  const page = await chrome.page(t);
  await boot(page);
  await signIn(page, pages.signInUrl);
  const session = await attached(t, chrome.cdp, page);
  const lifted = await liftLikeTheCli(t, page, { isolation: false });
  await linkCli(page, ['net', 'framebuster'], '1.90.6');
  const run = await mountSprinkle(page);
  const id = await run(openFrame(pages.refuses('older-cli')));
  const [load] = await pages.reported('older-cli', 'load');
  assert.deepEqual({ who: load.who, cookies: load.cookies }, { who: SIGNED_OUT, cookies: [] });
  assert.deepEqual(pages.sent('older-cli'), [[]]);
  const [frame, ...others] = await framebusters(session);
  assert.deepEqual(others, []);
  assert.deepEqual(
    { marker: frame[MARKER], credentialless: frame.credentialless },
    { marker: '', credentialless: '' }
  );
  await page.evaluate(plainFrame, pages.refuses('coep'), { credentialless: false, marked: true });
  assert.equal(
    pages.loads('coep'),
    0,
    "an older CLI lifts only the framing headers, so seven's COEP refuses a plain frame"
  );
  assert.deepEqual(
    lifted.filter((name) => name !== 'coep'),
    ['older-cli']
  );
  await run(closeFrame(id));
  assert.deepEqual(await framebusters(session), []);

  await page.evaluate(fakeExtension, '7.19.0');
  const url = pages.plain('older-extension');
  await run(openFrame(url));
  const [older] = await pages.reported('older-extension', 'load');
  assert.deepEqual({ who: older.who, cookies: older.cookies }, { who: SIGNED_OUT, cookies: [] });
  const [registered] = await framebusters(session);
  const [opened] = await page.evaluate(() => globalThis.fakeFrames.map(({ src }) => src));
  assert.deepEqual(
    { src: registered.src, credentialless: registered.credentialless },
    { src: opened, credentialless: '' }
  );
});
