import assert from 'node:assert/strict';
import { test } from 'node:test';
import { boot, run, shows } from './bios.mjs';
import { startFakeVault } from './fake-vault.mjs';
import { chrome, fake, logged, override } from './vault-fixture.mjs';

const KERNEL_HOOK = `() => {
  const Native = globalThis.Worker;
  const replies = new Map();
  globalThis.Worker = class extends Native {
    constructor(url, options) {
      super(url, options);
      if (options?.name !== 'slicc-kernel') return;
      globalThis.kernelWorker = this;
      const post = this.postMessage.bind(this);
      this.postMessage = (message, transfer) => {
        const answer = message?.sealedReply;
        if (answer && replies.has(answer.id)) {
          replies.get(answer.id)(answer);
          replies.delete(answer.id);
          return;
        }
        return post(message, transfer);
      };
    }
  };
  globalThis.askLikeTheKernel = (req) =>
    new Promise((resolve) => {
      const id = 'kernel-like-' + replies.size + '-' + performance.now();
      replies.set(id, resolve);
      globalThis.kernelWorker.dispatchEvent(new MessageEvent('message', { data: { sealedAsk: { id, req } } }));
    });
}`;

const leftovers = (page, needles) =>
  page.evaluate(async (needles) => {
    const found = [];
    const hit = (where, text) => {
      if (needles.some((needle) => text.includes(needle))) found.push(where);
    };
    for (let i = 0; i < localStorage.length; i += 1) {
      const key = localStorage.key(i);
      hit(`localStorage ${key}`, `${key}\n${localStorage.getItem(key)}`);
    }
    const ask = (request) =>
      new Promise((resolve, reject) => {
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
    let stores = 0;
    for (const { name } of await indexedDB.databases()) {
      const db = await ask(indexedDB.open(name));
      for (const store of db.objectStoreNames) {
        const items = db.transaction(store).objectStore(store);
        const [keys, values] = [await ask(items.getAllKeys()), await ask(items.getAll())];
        hit(`indexedDB ${name}/${store}`, JSON.stringify([keys, values]));
        stores += 1;
      }
      db.close();
    }
    const latin = new TextDecoder('latin1');
    let files = 0;
    const walk = async (dir, path) => {
      try {
        for await (const [name, handle] of dir.entries()) {
          if (handle.kind === 'directory') await walk(handle, `${path}${name}/`);
          else {
            hit(`opfs ${path}${name}`, latin.decode(await (await handle.getFile()).arrayBuffer()));
            files += 1;
          }
        }
      } catch (error) {
        if (error.name !== 'NotFoundError') throw error;
      }
    };
    await walk(await navigator.storage.getDirectory(), '/');
    return { found, stores, files };
  }, needles);

const pageGids = (from, to) =>
  fake.log
    .slice(from, to)
    .filter((entry) => entry.op === 'hello' && entry.role === 'page')
    .map((entry) => entry.sudoGid);

const reloadsVaultInOwn = (origin) =>
  `() => { if (location.origin !== ${JSON.stringify(origin)}) return; globalThis.sliccKernelDebug = true; let hook; Object.defineProperty(globalThis, 'sliccBrowserHook', { configurable: true, get: () => hook, set(value) { hook = value; const frame = document.querySelector('iframe[data-vault=core]'); globalThis.sliccOwnStarted = Boolean(frame); frame?.setAttribute('src', frame.getAttribute('src')); } }); }`;

test('the agent port: the scrub pair reaches the worker before a put answer, and { vault, scrub } comes again after a frame reload', async (t) => {
  fake.set({ locked: false, secrets: [], version: 0 });
  const page = await chrome.page(t);
  await page.init(override(fake.origin));
  await boot(page);
  const before = fake.log.length;
  await page.evaluate(async (origin) => {
    const { createVault } = await import('/os/vault.js');
    const kept = new Map();
    const storage = {
      getItem: (key) => kept.get(key) ?? null,
      setItem: (key, value) => kept.set(key, value),
      removeItem: (key) => kept.delete(key),
    };
    const order = [];
    const ports = [];
    const worker = {
      postMessage(message) {
        if (message.vault) {
          ports.push(message.vault);
          order.push('vault');
        } else order.push(`scrub:${message.scrub?.version}`);
      },
    };
    const vault = createVault({ origin, storage });
    vault.attach(worker);
    window.agentVault = { vault, order, ports };
  }, fake.origin);
  await page.until(
    () =>
      window.agentVault.vault.port.availability() === 'ready' &&
      window.agentVault.order.includes('vault')
  );
  const order = await page.evaluate(async () => {
    const { vault, order } = window.agentVault;
    await vault.port.put('HARBOR_API_KEY', 'harbor-value-1234');
    order.push('put');
    return order;
  });
  assert.equal(order[0], 'vault');
  assert.deepEqual(order.slice(-2), ['scrub:1', 'put']);
  const since = fake.log.slice(before);
  assert.ok(
    since.some((entry) => entry.op === 'hello' && entry.role === 'agent') ||
      (await logged(() =>
        fake.log.slice(before).some((entry) => entry.op === 'hello' && entry.role === 'agent')
      ))
  );
  await page.evaluate(() => {
    const { frame } = window.agentVault.vault;
    frame.setAttribute('src', frame.getAttribute('src'));
  });
  await page.until(() => window.agentVault.order.filter((entry) => entry === 'vault').length === 2);
  const answer = await page.evaluate(
    () =>
      new Promise((resolve) => {
        const port = window.agentVault.ports.at(-1);
        port.onmessage = ({ data }) => {
          if (data.op === 'welcome') {
            port.postMessage({ v: 1, id: 1, op: 'records' });
            return;
          }
          resolve(data);
        };
      })
  );
  assert.deepEqual(answer, { v: 1, id: 1, error: { code: 'ENOTSUP', message: 'later' } });
  assert.ok(
    await logged(() => fake.log.some((entry) => entry.role === 'agent' && entry.op === 'records'))
  );
  await page.evaluate(() => window.agentVault.vault.close());
  assert.deepEqual(page.errors, []);
});

test('the kernel’s sessionMaterialize reaches the vault with exactly its fields and its values go back only to the kernel; a program’s is refused, and no value is left in a log or in storage', async (t) => {
  const own = await startFakeVault({ secrets: ['HARBOR_API_KEY'] });
  t.after(() => own.close());
  const page = await chrome.page(t);
  await page.init(override(own.origin));
  await page.init(KERNEL_HOOK);
  await boot(page);
  await page.until(() => {
    const vault = document.querySelector('slicc-app').model.vault;
    return vault?.availability() === 'ready' && vault.list()?.secrets.length === 1;
  });
  await page.until(() => !!globalThis.kernelWorker);
  const value = 'dummy-value-harbor_api_key';
  const placeholder = await page.evaluate(
    () => document.querySelector('slicc-app').model.vault.list().secrets[0].placeholder
  );
  const stamp = {
    pid: 77,
    ppid: 1,
    uid: 0,
    user: 'root',
    gid: 0,
    users: 'enforce',
    groups: [0],
    tag: 'curl',
  };
  const session = {
    stamp,
    session: 'sess_kernel_0123456789',
    host: 'api.harbor.test',
    port: 443,
    protocol: 'http1',
    position: 'header:authorization',
    verified: true,
    handshakeAt: Date.now(),
    exit: 'page',
    placeholders: [placeholder],
    head: { method: 'GET', path: '/v1/forecast' },
  };
  const reply = await page.evaluate((req) => globalThis.askLikeTheKernel(req), {
    v: 1,
    op: 'sessionMaterialize',
    caller: stamp,
    ...session,
  });
  assert.deepEqual(reply.reply, { values: { [placeholder]: value } });
  await logged(() => own.log.some((entry) => entry.op === 'session'));
  const relayed = own.log.filter((entry) => entry.op === 'session');
  assert.equal(relayed.length, 1);
  assert.deepEqual(relayed[0].fields, [...Object.keys(session), 'id', 'op', 'v'].sort());
  assert.deepEqual([relayed[0].stamp, relayed[0].head], [stamp, session.head]);
  const refused = await page.evaluate((req) => globalThis.askLikeTheKernel(req), {
    v: 1,
    op: 'sessionMaterialize',
    caller: stamp,
    ...session,
    placeholders: ['fnox_proxy_unknown'],
  });
  assert.deepEqual(refused.reply, { v: 1, error: { code: 'EACCES' } });
  await logged(() => own.log.filter((entry) => entry.op === 'session').length === 2);

  const request = JSON.stringify({ v: 1, op: 'sessionMaterialize', ...session });
  await run(
    page,
    `clear; exec 3<>/dev/sealed; printf '%s' '${request}' >&3 || echo "PROGRAM-REFUSED"; echo PROGRAM-DONE`
  );
  await shows(page, 'PROGRAM-DONE');
  const screen = await page.evaluate(() => {
    const { dock } = document.querySelector('slicc-app');
    const id = dock.api.panels
      .map((panel) => panel.id)
      .findLast((id) => id.startsWith('terminal:'));
    return dock.content(id).screen.textContent;
  });
  assert.match(screen, /PROGRAM-REFUSED/);
  assert.equal(own.log.filter((entry) => entry.op === 'session').length, 2);

  const left = await leftovers(page, [value]);
  assert.deepEqual(left.found, [], JSON.stringify(left));
  assert.ok(left.files > 100 && left.stores > 0, JSON.stringify(left));
  assert.ok(!page.console.some((line) => line.includes(value)), page.console.join('\n'));
  assert.ok(!page.errors.some((line) => line.includes(value)));
  assert.ok(!JSON.stringify(own.log).includes(value));
});

test('the kernel’s sessionAnchors reaches the vault with exactly its fields and only the anchors and pins come back; a program’s is refused, and no anchor is left in a log or in storage', async (t) => {
  const anchor = 'TUlJQmtUQ0NBVHVnQXdJQkFnSVVhbmNob3ItZm9yLWJpb3MtdGVzdA==';
  const pin = '47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU=';
  const own = await startFakeVault({
    secrets: ['HARBOR_DB_PASSWORD'],
    anchors: { 'db.harbor.test': { anchors: [anchor], pins: [pin] } },
  });
  t.after(() => own.close());
  const page = await chrome.page(t);
  await page.init(override(own.origin));
  await page.init(KERNEL_HOOK);
  await boot(page);
  await page.until(
    () => document.querySelector('slicc-app').model.vault?.availability() === 'ready'
  );
  await page.until(() => !!globalThis.kernelWorker);
  const stamp = {
    pid: 81,
    ppid: 1,
    uid: 0,
    user: 'root',
    gid: 0,
    users: 'enforce',
    groups: [0],
    tag: 'psql',
  };
  const ask = {
    stamp,
    session: 'sess_kernel_anchor_0123456789',
    host: 'db.harbor.test',
    port: 5432,
    protocol: 'pg',
    exit: 'device:local:H-FuXm3ZyTMQF_kkC0Y_qQ',
  };
  const answered = await page.evaluate((req) => globalThis.askLikeTheKernel(req), {
    v: 1,
    op: 'sessionAnchors',
    caller: stamp,
    ...ask,
  });
  assert.deepEqual(answered.reply, { anchors: [anchor], pins: [pin] });
  assert.ok(
    await logged(() => own.log.some((entry) => entry.op === 'anchors')),
    JSON.stringify(own.log.map((entry) => entry.op))
  );
  const relayed = own.log.filter((entry) => entry.op === 'anchors');
  assert.equal(relayed.length, 1);
  assert.deepEqual(relayed[0].fields, [...Object.keys(ask), 'id', 'op', 'v'].sort());
  assert.deepEqual([relayed[0].stamp, relayed[0].exit], [stamp, ask.exit]);
  const refused = await page.evaluate((req) => globalThis.askLikeTheKernel(req), {
    v: 1,
    op: 'sessionAnchors',
    caller: stamp,
    ...ask,
    host: 'other.harbor.test',
  });
  assert.deepEqual(refused.reply, { v: 1, error: { code: 'EACCES' } });
  assert.ok(
    await logged(() => own.log.filter((entry) => entry.op === 'anchors').length === 2),
    JSON.stringify(own.log.map((entry) => entry.op))
  );

  const scram = {
    clientFirstBare: 'n=harbor,r=fyko+d2lbbFgONRv9qkxdawL',
    serverFirst: 'r=fyko+d2lbbFgONRv9qkxdawL3rfcNHYJY1ZVvWVs7j,s=QSXCR+Q6sek8bf92,i=4096',
    clientFinalBare: 'c=biws,r=fyko+d2lbbFgONRv9qkxdawL3rfcNHYJY1ZVvWVs7j',
    proof: 'v0X8v3Bz2T0CJGbJQyF0X+HI4Ts=',
  };
  const login = {
    ...ask,
    position: 'scram-sha-256',
    verified: true,
    verifiedBy: 'anchored',
    anchor,
    handshakeAt: Date.now(),
    scram,
  };
  await page.evaluate((req) => globalThis.askLikeTheKernel(req), {
    v: 1,
    op: 'sessionMaterialize',
    caller: stamp,
    ...login,
  });
  assert.ok(
    await logged(() => own.log.some((entry) => entry.op === 'session')),
    JSON.stringify(own.log.map((entry) => entry.op))
  );
  const carried = own.log.find((entry) => entry.op === 'session');
  assert.deepEqual(carried.fields, [...Object.keys(login), 'id', 'op', 'v'].sort());
  assert.deepEqual(
    { verifiedBy: carried.verifiedBy, anchor: carried.anchor, scram: carried.scram },
    { verifiedBy: 'anchored', anchor, scram }
  );

  const request = JSON.stringify({ v: 1, op: 'sessionAnchors', ...ask });
  await run(
    page,
    `clear; exec 3<>/dev/sealed; printf '%s' '${request}' >&3 || echo "PROGRAM-REFUSED"; echo PROGRAM-DONE`
  );
  await shows(page, 'PROGRAM-DONE');
  const screen = await page.evaluate(() => {
    const { dock } = document.querySelector('slicc-app');
    const id = dock.api.panels
      .map((panel) => panel.id)
      .findLast((id) => id.startsWith('terminal:'));
    return dock.content(id).screen.textContent;
  });
  assert.match(screen, /PROGRAM-REFUSED/);
  assert.equal(own.log.filter((entry) => entry.op === 'anchors').length, 2);

  const left = await leftovers(page, [anchor, pin, scram.proof]);
  assert.deepEqual(left.found, [], JSON.stringify(left));
  assert.ok(left.files > 100 && left.stores > 0, JSON.stringify(left));
  assert.ok(
    !page.console.some((line) => line.includes(anchor) || line.includes(pin)),
    page.console.join('\n')
  );
  assert.ok(!page.errors.some((line) => line.includes(anchor) || line.includes(pin)));
});

test('a follower never names a sudo gid, not even one left in localStorage, and a tab that takes over names none in a page hello before its kernel answers, then its kernel’s', async (t) => {
  const first = await chrome.page(t);
  await first.init(override(fake.origin));
  await boot(first);
  assert.ok(
    await logged(() =>
      fake.log.some((entry) => entry.op === 'hello' && Number.isInteger(entry.sudoGid))
    )
  );
  const { sudoGid } = fake.log.findLast(
    (entry) => entry.op === 'hello' && Number.isInteger(entry.sudoGid)
  );
  assert.equal(await first.evaluate(() => localStorage.getItem('slicc-os.vault-sudo-gid')), null);
  await first.evaluate(
    (gid) => localStorage.setItem('slicc-os.vault-sudo-gid', gid),
    String(sudoGid)
  );
  const before = fake.log.length;
  const second = await first.tab();
  await second.init(reloadsVaultInOwn(new URL(chrome.url).origin));
  await second.goto('/');
  await second.until(
    () => document.querySelector('slicc-app')?.model?.tabs?.state().role === 'follower'
  );
  assert.ok(await logged(() => pageGids(before).length > 0));
  await second.evaluate(() => {
    const frame = document.querySelector('iframe[data-vault=core]');
    frame.setAttribute('src', frame.getAttribute('src'));
  });
  assert.ok(await logged(() => pageGids(before).length > 1), JSON.stringify(pageGids(before)));
  const promoted = fake.log.length;
  const followed = pageGids(before, promoted);
  assert.ok(
    followed.every((gid) => gid === null),
    JSON.stringify(followed)
  );
  await first.close();
  await second.within(
    120000,
    () => document.querySelector('slicc-app')?.model?.tabs?.state().role === 'owner'
  );
  assert.equal(await second.evaluate(() => globalThis.sliccOwnStarted), true);
  assert.ok(
    await logged(() => pageGids(promoted).includes(sudoGid)),
    JSON.stringify(pageGids(promoted))
  );
  const taken = pageGids(promoted);
  assert.equal(taken[0], null, JSON.stringify(taken));
  assert.ok(
    taken.slice(taken.indexOf(sudoGid)).every((gid) => gid === sudoGid),
    JSON.stringify(taken)
  );
  assert.equal(await second.evaluate(() => localStorage.getItem('slicc-os.vault-sudo-gid')), null);
  assert.deepEqual(second.errors, []);
});
