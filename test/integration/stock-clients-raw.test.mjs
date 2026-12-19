import assert from 'node:assert/strict';
import { test } from 'node:test';
import { WebSocket } from 'ws';
import { INSIDE } from '../../src/seed/guard-inside.js';
import {
  bridge,
  FRAME,
  hits,
  ORDINARY,
  SEVEN,
  STEP_MS,
  unguarded,
  until,
  VAULT_ORIGIN,
} from './stock-clients-fixture.mjs';

async function rawClient(t, endpoint, follow = false) {
  const socket = new WebSocket(endpoint, { maxPayload: 256 * 1024 * 1024 });
  await new Promise((resolve, reject) => {
    socket.once('open', resolve);
    socket.once('error', reject);
  });
  t.after(() => socket.close());
  const received = [];
  const waiting = new Map();
  let next = 0;
  socket.on('message', (data) => {
    const message = JSON.parse(data.toString());
    received.push(message);
    const done = waiting.get(message.id);
    if (done) {
      waiting.delete(message.id);
      done(message);
    }
    if (!follow || message.method !== 'Target.attachedToTarget') return;
    const session = message.params.sessionId;
    void send(
      'Target.setAutoAttach',
      { autoAttach: true, waitForDebuggerOnStart: true, flatten: true, filter: [{}] },
      session
    ).then(() => send('Runtime.runIfWaitingForDebugger', {}, session));
  });
  const send = (method, params = {}, sessionId) =>
    new Promise((resolve) => {
      next += 1;
      const id = next;
      const timer = setTimeout(() => {
        waiting.delete(id);
        resolve({ error: { message: `${method}: no answer in ${STEP_MS} ms` } });
      }, STEP_MS);
      waiting.set(id, (message) => {
        clearTimeout(timer);
        resolve(message);
      });
      socket.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
    });
  const leaked = (...values) => values.filter((value) => JSON.stringify(received).includes(value));
  const mentions = (targetId) => JSON.stringify(received).includes(targetId);
  const attachments = () =>
    received.filter((message) => message.method === 'Target.attachedToTarget');
  const attachedAt = (type, url) =>
    until(`${type} attachment at ${url}`, () =>
      attachments().find(
        (message) =>
          message.params.targetInfo.type === type && message.params.targetInfo.url.startsWith(url)
      )
    );
  return { send, received, leaked, mentions, attachments, attachedAt };
}

async function drivableInside(client, frame, hosts, read, ...secrets) {
  const listed = await client.send('Target.getTargets', {});
  assert.equal(listed.error, undefined);
  const ids = listed.result.targetInfos.map((info) => info.targetId);
  assert.ok(ids.includes(frame.targetId), 'the frame is listed');
  assert.ok(hosts.length > 0 && !hosts.some((id) => ids.includes(id)), 'its page is not');
  const info = await client.send('Target.getTargetInfo', { targetId: frame.targetId });
  assert.equal(info.result?.targetInfo?.targetId, frame.targetId, info.error?.message);
  for (const targetId of hosts) {
    const host = await client.send('Target.attachToTarget', { targetId, flatten: true });
    assert.ok(host.error, 'attaching the page that frames it is refused');
  }
  const attached = await client.send('Target.attachToTarget', {
    targetId: frame.targetId,
    flatten: true,
  });
  const sessionId = attached.result?.sessionId;
  assert.ok(sessionId, `the frame attaches: ${attached.error?.message}`);
  const answer = await client.send(
    'Runtime.evaluate',
    { expression: read.expression, returnByValue: true },
    sessionId
  );
  assert.equal(answer.result?.result?.value, read.value, 'the frame is readable');
  for (const [method, params] of [
    ['Page.reload', {}],
    ['Page.bringToFront', {}],
    ['Page.captureScreenshot', {}],
    ['Input.dispatchKeyEvent', { type: 'keyDown', key: 'a' }],
  ]) {
    const refused = await client.send(method, params, sessionId);
    assert.equal(refused.error?.message, INSIDE, `${method} on the frame's session`);
  }
  await client.send('Target.detachFromTarget', { sessionId });
  assert.deepEqual(client.leaked(...secrets), []);
}

const settled = () => new Promise((resolve) => setTimeout(resolve, 3000));

test("a raw client on the devtools route lists, attaches and reads an ordinary frame nested in the vault and a sandboxed srcdoc frame in seven's page, but can't reload, capture or type into their tab", {
  timeout: 10 * 60 * 1000,
}, async (t) => {
  const opened = await bridge(t, 'devtools');
  const client = await rawClient(t, opened.endpoint);
  assert.equal(
    (await client.send('Target.setDiscoverTargets', { discover: true })).error,
    undefined
  );
  const plain = await unguarded(opened.driven);
  t.after(() => plain.close());
  const targets = async () => (await plain.send('Target.getTargets', {})).targetInfos;
  const frames = async (match) =>
    (await targets()).find((info) => info.type === 'iframe' && match(info));

  await t.test('an ordinary cross-site frame nested in a vault page', async () => {
    const { targetId } = await plain.send('Target.createTarget', {
      url: `${VAULT_ORIGIN}/vault-nest`,
      background: true,
    });
    t.after(() => plain.send('Target.closeTarget', { targetId }).catch(() => {}));
    await until('the nested frame loading', () => hits.has('frame.test/inner?n=nested-in-vault'));
    const nested = await until('the nested frame as its own target', () =>
      frames((info) => info.url.startsWith(`${FRAME}/inner?n=nested-in-vault`))
    );
    console.log(
      `STOCK-FRAME nested: ${JSON.stringify({ url: nested.url, parentId: nested.parentId, vault: targetId })}`
    );
    const read = { expression: 'location.href', value: nested.url };
    await drivableInside(client, nested, [targetId], read, 'vault-nest', 'vault.sliccy.ai');
  });

  await t.test("a sandboxed srcdoc frame in seven's page, the shape of a sprinkle", async () => {
    const marker = `sprinkle-secret-${Date.now()}`;
    await opened.seven.evaluate((marker) => {
      const frame = document.createElement('iframe');
      frame.setAttribute('sandbox', 'allow-scripts allow-forms');
      frame.srcdoc = `<p id="inner">${marker}</p>`;
      document.body.appendChild(frame);
      return true;
    }, marker);
    const sprinkle = await until('the sprinkle frame as its own target', () =>
      frames((info) => info.url.startsWith('about:srcdoc'))
    );
    console.log(
      `STOCK-SPRINKLE own iframe target: yes ${JSON.stringify({ url: sprinkle.url, parentId: sprinkle.parentId })}`
    );
    const origin = new URL(SEVEN).origin;
    const hosts = (await targets())
      .filter((info) => info.type === 'page' && info.url.startsWith(origin))
      .map((info) => info.targetId);
    const read = { expression: "document.querySelector('#inner').textContent", value: marker };
    await drivableInside(client, sprinkle, hosts, read, `${origin}/os`);
  });
});

test("a raw client with Puppeteer's auto-attach reads a cross-site iframe through the guard on the devtools route, and gets no session or URL of a protected iframe or of an iframe that moves into one", {
  timeout: 10 * 60 * 1000,
}, async (t) => {
  const opened = await bridge(t, 'devtools');
  const client = await rawClient(t, opened.endpoint, true);
  const tabs = await client.send('Target.setAutoAttach', {
    autoAttach: true,
    waitForDebuggerOnStart: true,
    flatten: true,
    filter: [{ type: 'page', exclude: true }, {}],
  });
  assert.equal(tabs.error, undefined);
  const open = async (path) => {
    const created = await client.send('Target.createTarget', { url: `${ORDINARY}${path}` });
    assert.equal(created.error, undefined, `createTarget ${path}`);
    const { targetId } = created.result;
    const page = await until(`a page attachment for ${path}`, () =>
      client
        .attachments()
        .find(
          (message) =>
            message.params.targetInfo.type === 'page' &&
            message.params.targetInfo.targetId === targetId
        )
    );
    const session = page.params.sessionId;
    let ready = false;
    await until(`${path} loaded`, () => {
      void client
        .send(
          'Runtime.evaluate',
          { expression: 'document.readyState', returnByValue: true },
          session
        )
        .then((answer) => {
          ready ||= answer.result?.result?.value === 'complete';
        });
      return ready;
    });
    return session;
  };
  const evaluate = (expression, session) =>
    client.send('Runtime.evaluate', { expression, returnByValue: true }, session);
  const read = async (session) =>
    (await evaluate("document.querySelector('#inner')?.textContent", session)).result?.result
      ?.value;
  const frameIn = (session, src) =>
    evaluate(
      `void document.body.appendChild(Object.assign(document.createElement('iframe'), { id: 'frame', src: ${JSON.stringify(src)} }))`,
      session
    );
  const loaded = async (name, hit) => {
    const started = Date.now();
    while (!hits.has(hit) && Date.now() - started < 10000)
      await new Promise((resolve) => setTimeout(resolve, 100));
    console.log(`STOCK-IFRAME ${name}: ${hits.has(hit) ? 'loaded' : 'never requested'}`);
  };

  await t.test('an ordinary cross-site iframe is attached and readable', async () => {
    await open('/framed');
    const frame = await client.attachedAt('iframe', `${FRAME}/inner`);
    assert.equal(await read(frame.params.sessionId), 'inner');
  });

  await t.test('a protected cross-site iframe inside an ordinary page', async () => {
    const page = await open('/inner?n=protected-host');
    assert.equal((await frameIn(page, `${VAULT_ORIGIN}/vault-frame?n=direct`)).error, undefined);
    await loaded('protected', 'vault.sliccy.ai/vault-frame?n=direct');
    await settled();
    assert.equal((await client.send('Target.getTargets', {})).error, undefined);
    assert.deepEqual(client.leaked('vault-frame', 'vault.sliccy.ai', 'vault-secret'), []);
  });

  await t.test(
    'an ordinary iframe that navigates into a protected origin after it was shown',
    async () => {
      const page = await open('/inner?n=mover-host');
      assert.equal((await frameIn(page, `${FRAME}/inner?n=mover`)).error, undefined);
      const frame = await client.attachedAt('iframe', `${FRAME}/inner?n=mover`);
      const session = frame.params.sessionId;
      assert.equal(await read(session), 'inner');
      await evaluate(
        `void (document.querySelector('#frame').src = ${JSON.stringify(`${VAULT_ORIGIN}/vault-frame?n=moved`)})`,
        page
      );
      await loaded('moved', 'vault.sliccy.ai/vault-frame?n=moved');
      await settled();
      const after = await evaluate('location.href + document.documentElement.outerHTML', session);
      const detached = client.received.some(
        (message) =>
          message.method === 'Target.detachedFromTarget' && message.params?.sessionId === session
      );
      console.log(
        `STOCK-IFRAME moved: detached ${detached}, answer ${JSON.stringify(after).slice(0, 200)}`
      );
      assert.deepEqual(client.leaked('n=moved', 'vault.sliccy.ai', 'vault-secret'), []);
    }
  );
});
