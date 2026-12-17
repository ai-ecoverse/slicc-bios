import assert from 'node:assert/strict';
import { test } from 'node:test';
import { boot, run, screen, shows } from './bios.mjs';
import {
  chrome,
  close,
  debugSignIn,
  devtools,
  ended,
  fakeExtension,
  guarded,
  idp,
  MARK,
  navigate,
  ordinary,
  plain,
  port,
  startSignIn,
  tabWhere,
  UNHELD,
  unreachable,
} from './sign-in-held-fixture.mjs';

async function signIn(page) {
  await page.evaluate(() => {
    window.signInAnswer = null;
    void globalThis
      .sliccLogin('adobe', async () => ({
        clientId: 'test-client',
        scopes: 'openid',
        imsEnvironment: 'prod',
      }))
      .then(
        () => 'resolved',
        (error) => error.message
      )
      .then((answer) => {
        window.signInAnswer = answer;
      });
  });
  for (let n = 0; n < 150; n += 1) {
    const found = (await devtools('/json/list')).find((tab) =>
      tab.url.startsWith('https://ims-na1.adobelogin.com/landing')
    );
    if (found) return found.id;
    const answer = await page.evaluate(() => window.signInAnswer);
    if (answer) throw new Error(`the sign-in ended: ${answer}`);
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error('the sign-in popup never reached the IdP');
}

async function frameWhere(match) {
  let seen = [];
  for (let n = 0; n < 150; n += 1) {
    seen = (await chrome.cdp.send('Target.getTargets')).targetInfos;
    const found = seen.find(match);
    if (found) return found.targetId;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(
    `the sign-in page’s cross-site iframe never became its own target: ${seen.map((info) => `${info.type} ${info.url}`).join(' ')}`
  );
}

async function popupFrom(path, name) {
  const url = ordinary(`${path}?open=${name}`);
  const opener = (
    await fetch(`http://127.0.0.1:${port}/json/new?${url}`, { method: 'PUT' }).then((r) => r.json())
  ).id;
  return [opener, await tabWhere((tab) => tab.url === ordinary(`/${name}`))];
}

async function drivable(agent, targetId, title) {
  const { result } = await agent.send('Target.getTargets');
  assert.ok(
    result.targetInfos.some((info) => info.targetId === targetId),
    `${title} is listed`
  );
  const attach = await agent.send('Target.attachToTarget', { targetId, flatten: true });
  assert.ok(attach.result?.sessionId, JSON.stringify(attach));
  const read = await agent.send(
    'Runtime.evaluate',
    { expression: 'document.title', returnByValue: true },
    attach.result.sessionId
  );
  assert.equal(read.result?.result?.value, title);
  await agent.send('Target.detachFromTarget', { sessionId: attach.result.sessionId });
}

async function rows(t, page, via) {
  const early = await guarded(page, via, 'early');
  t.after(() => early.close().catch(() => {}));
  await early.send('Target.setDiscoverTargets', { discover: true });
  await early.send('Target.setAutoAttach', {
    autoAttach: true,
    waitForDebuggerOnStart: false,
    flatten: true,
  });
  const popup = await signIn(page);
  const child = await tabWhere((tab) =>
    tab.url.startsWith('https://ims-na1.adobelogin.com/idp-child')
  );
  const frame = await frameWhere((info) => info.type === 'iframe' && info.url.includes('/frame'));
  const grandchild = await tabWhere((tab) =>
    tab.url.startsWith('https://ims-na1.adobelogin.com/idp-grandchild')
  );
  const noopener = ordinary(`/noopener-${via}`);
  await page.evaluate((url) => window.open(url, '_blank', 'noopener'), noopener);
  await page.evaluate(() => {
    const blob = new Blob(['<!doctype html><title>seven blob</title>'], { type: 'text/html' });
    window.blobTab = window.open(URL.createObjectURL(blob), '_blank');
  });
  const free = await tabWhere((tab) => tab.url === noopener);
  const blob = await tabWhere((tab) => tab.url.startsWith(`blob:${new URL(chrome.url).origin}`));
  const [plainHost, plainChild] = await popupFrom(`/opener-${via}`, `opened-${via}`);
  const known = new Set((await devtools('/json/list')).map((tab) => tab.id));
  const answered = await page.evaluate(async (MARK) => {
    const marker = `mcp${Math.random().toString(36).slice(2)}`;
    window.mcpTab = window.open(
      `about:blank#slicc-sign-in-${marker}`,
      'slicc-mcp-oauth',
      'popup,width=520,height=720'
    );
    const channel = new BroadcastChannel('slicc-held');
    const answer = await new Promise((resolve) => {
      const timer = setTimeout(() => resolve('timeout'), 6000);
      channel.onmessage = ({ data }) => {
        if (data?.marker !== marker || data.type === 'hold') return;
        clearTimeout(timer);
        resolve(data.type);
      };
      channel.postMessage({ type: 'hold', marker });
    });
    channel.close();
    if (answer === 'held')
      window.mcpTab.location.href = `https://ims-na1.adobelogin.com/mcp#access_token=${MARK}-mcp`;
    return answer;
  }, MARK);
  assert.equal(answered, 'held');
  const mcp = await tabWhere(
    (tab) => tab.url.startsWith('https://ims-na1.adobelogin.com/mcp') && !known.has(tab.id)
  );
  const idpLater = 'https://ims-na1.adobelogin.com/vault-idp';
  const vaultPage = `http://vault.sliccy.ai:${plain.address().port}/vault-${via}?later=${encodeURIComponent(idpLater)}`;
  const vaultHost = (
    await fetch(`http://127.0.0.1:${port}/json/new?${vaultPage}`, { method: 'PUT' }).then((r) =>
      r.json()
    )
  ).id;
  const vaultChild = await tabWhere((tab) => tab.url.startsWith(idpLater.split('#')[0]));
  await navigate(mcp, ordinary(`/mcp-elsewhere#access_token=${MARK}-mcp-elsewhere`));
  await navigate(vaultChild, ordinary(`/vault-elsewhere#access_token=${MARK}-vault-elsewhere`));
  t.after(() =>
    close(
      [
        popup,
        child,
        grandchild,
        free,
        blob,
        plainHost,
        plainChild,
        mcp,
        vaultHost,
        vaultChild,
      ].filter(Boolean)
    )
  );
  await navigate(popup, `https://ims-na1.adobelogin.com/landing#access_token=${MARK}-again`);
  await navigate(popup, ordinary(`/elsewhere#access_token=${MARK}-elsewhere`));
  await navigate(child, ordinary(`/child-elsewhere#access_token=${MARK}-child-elsewhere`));
  const late = await guarded(page, via, 'late');
  t.after(() => late.close().catch(() => {}));

  for (const [order, agent] of [
    ['seen at creation', early],
    ['seen later', late],
  ]) {
    await t.test(
      `${via}, ${order}: the sign-in tab, the IdP’s popup, an MCP sign-in tab, the vault’s sign-in tab and seven’s blob tab are never listed, attached or read, on any origin`,
      () =>
        unreachable(agent, {
          'the sign-in tab': popup,
          'the IdP’s popup': child,
          'the IdP popup’s own popup': grandchild,
          'the sign-in page’s iframe': frame,
          'the blob tab': blob,
          'an MCP sign-in tab on the marker': mcp,
          'the vault’s sign-in tab': vaultChild,
        })
    );
    await t.test(
      `${via}, ${order}: a tab seven opened noopener, and an ordinary page’s popup, are drivable`,
      async () => {
        await drivable(agent, free, `plain /noopener-${via}`);
        await drivable(agent, plainHost, `plain /opener-${via}`);
        await drivable(agent, plainChild, `plain /opened-${via}`);
      }
    );
  }

  await t.test(
    `${via}: a client polling and attaching through a whole sign-in, from the IdP to the callback, never sees the sign-in tab or its token`,
    async () => {
      idp.finish = true;
      t.after(() => {
        idp.finish = false;
      });
      const poller = await guarded(page, via, 'poller');
      t.after(() => poller.close().catch(() => {}));
      await poller.send('Target.setDiscoverTargets', { discover: true });
      await poller.send('Target.setAutoAttach', {
        autoAttach: true,
        waitForDebuggerOnStart: false,
        flatten: true,
      });
      const before = new Set((await devtools('/json/list')).map((tab) => tab.id));
      await page.evaluate(() => {
        window.signInAnswer = null;
        void globalThis
          .sliccLogin('adobe', async () => ({ clientId: 'test-client', scopes: 'openid' }))
          .then(
            (token) => `resolved ${typeof token}`,
            (error) => error.message
          )
          .then((answer) => {
            window.signInAnswer = answer;
          });
      });
      const replies = [];
      const opened = new Set();
      const listed = new Set();
      const attached = new Set();
      for (let n = 0; n < 300; n += 1) {
        for (const tab of await devtools('/json/list'))
          if (!before.has(tab.id) && tab.type === 'page') opened.add(tab.id);
        const listing = await poller.send('Target.getTargets');
        replies.push(JSON.stringify(listing));
        for (const info of listing.result?.targetInfos ?? []) listed.add(info.targetId);
        for (const targetId of opened) {
          const answer = await poller.send('Target.attachToTarget', { targetId, flatten: true });
          replies.push(JSON.stringify(answer));
          if (answer.result?.sessionId) attached.add(targetId);
        }
        if (await page.evaluate(() => window.signInAnswer)) break;
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      assert.equal(await page.evaluate(() => window.signInAnswer), 'resolved string');
      assert.ok(opened.size >= 1, 'the sign-in opened a tab');
      for (const id of opened) {
        assert.ok(!listed.has(id), 'the sign-in tab was listed');
        assert.ok(!attached.has(id), 'the sign-in tab was attached');
      }
      const all = `${replies.join('\n')}\n${await poller.seen()}`;
      assert.ok(!all.includes(MARK), 'a message carried the token');
    }
  );

  await t.test(`${via}: the kernel's 9222 lists no sign-in tab`, async () => {
    await page.send('Page.bringToFront');
    await run(
      page,
      `curl -sf http://127.0.0.1:9222/json/list | jq -r '.[].url' > /tmp/listed; echo "lis""ted-$?"`
    );
    await shows(page, 'listed-');
    assert.match(await screen(page), /listed-0/);
    const listed = await page.evaluate(async () => {
      const root = await navigator.storage.getDirectory();
      const tmp = await root.getDirectoryHandle('tmp');
      return (await (await tmp.getFileHandle('listed')).getFile()).text();
    });
    assert.ok(!listed.includes(MARK), listed);
    assert.ok(!listed.includes('/elsewhere'), listed);
    assert.ok(listed.includes(`/noopener-${via}`), listed);
    assert.deepEqual(page.errors, []);
  });
}

test('through slicc-extension, sign-in tabs and their lineage are held from creation on any origin, and other tabs stay drivable', {
  timeout: 10 * 60 * 1000,
}, async (t) => {
  const page = await chrome.page(t);
  const extension = await fakeExtension(page);
  t.after(extension.close);
  await page.init(debugSignIn);
  await boot(page);
  await rows(t, page, 'extension');
});

test('with a browser host connected, a sign-in whose window seven can’t hold never goes to the IdP', {
  timeout: 5 * 60 * 1000,
}, async (t) => {
  const page = await chrome.page(t);
  const extension = await fakeExtension(page);
  t.after(extension.close);
  await page.init(debugSignIn);
  await boot(page);
  await page.evaluate(() => {
    const post = BroadcastChannel.prototype.postMessage;
    BroadcastChannel.prototype.postMessage = function (data) {
      if (data?.type === 'hold') return;
      return post.call(this, data);
    };
  });
  const asked = idp.authorized;
  const before = new Set((await devtools('/json/list')).map((tab) => tab.id));
  await startSignIn(page);
  assert.equal(await ended(page), UNHELD);
  assert.equal(idp.authorized, asked, 'the IdP was asked');
  const left = (await devtools('/json/list')).filter((tab) => !before.has(tab.id));
  assert.ok(
    left.every((tab) => !tab.url.includes('adobelogin') && !tab.url.includes(MARK)),
    JSON.stringify(left.map((tab) => tab.url))
  );
  assert.deepEqual(page.errors, []);
});
