import assert from 'node:assert/strict';
import { test } from 'node:test';
import { boot, ready, run } from './bios.mjs';
import { cdpNode, chrome, fakeNode, fakeRow, KEY, shell } from './link-fixture.mjs';
import { shoot } from './shots.mjs';

function grantProbe() {
  const post = Worker.prototype.postMessage;
  globalThis.hostfsGrants = [];
  Worker.prototype.postMessage = function (message, ...rest) {
    const grant = message?.hostfsGrant?.grant;
    if (grant) globalThis.hostfsGrants.push(structuredClone(grant.capabilities));
    return post.call(this, message, ...rest);
  };
}

const CDP_NOTE = "Update slicc to 1.47.3 or later to share this computer's browsers.";

test('a folder’s capabilities from the node’s HELLO reach the kernel’s hostfs grant as the node sent them, unknown keys included', async (t) => {
  const capabilities = { ranges: true, maxIo: 4096, extra: 1 };
  const page = await chrome.page(t);
  await page.init(grantProbe);
  await boot(page);
  await ready(page);
  await page.evaluate(fakeNode, KEY, {
    host: 'Caps-Node',
    caps: ['fs'],
    mounts: [{ name: 'caps', capabilities }],
  });
  await page.until(
    () =>
      document.querySelector('slicc-app').model.network.status().links?.devices[0]?.folders
        ?.length === 1
  );
  await run(page, 'mkdir -p /mnt/caps && mount -t hostfs caps-node/caps /mnt/caps');
  await page.until(() => globalThis.hostfsGrants.length > 0);
  assert.deepEqual(await page.evaluate(() => globalThis.hostfsGrants), [capabilities]);
});

for (const [said, version] of [
  ['1.47.2', '1.47.2'],
  ['no version', undefined],
]) {
  test(`a node that offers cdp with ${said} in its HELLO shares no browsers: none on its device row, which says to update slicc, none on the 9222 facade, none after a browsers update, and no cdp opens, while net and its folders still work`, async (t) => {
    const page = await chrome.page(t);
    await page.init(grantProbe);
    await boot(page);
    await ready(page);
    await cdpNode(page, version);
    const row = await fakeRow(page);
    assert.equal(row.browsers, undefined, JSON.stringify(row));
    assert.equal(row.note, CDP_NOTE);
    const listed = await shell(
      page,
      "curl -s 'http://127.0.0.1:9222/json/list?runtime=nope'",
      'old-cdp-nope'
    );
    assert.match(listed.out, /unknown runtime/);
    assert.doesNotMatch(listed.out, /fake-node\//);
    const driven = await shell(
      page,
      "playwright-cli --runtime fake-node/chrome open 'data:text/html,<title>x</title>'",
      'old-cdp-open'
    );
    assert.notEqual(driven.code, '0', driven.out);
    assert.match(driven.out, /unknown runtime/);
    await page.evaluate(() =>
      globalThis.fakeNodeOpen(2, { kind: 'browsers', browsers: [{ id: 'edge', name: 'Edge' }] })
    );
    await page.until(() => globalThis.fakeNodeLog.some((m) => m.answered === 2 && m.type === 4));
    const raw = await shell(
      page,
      "curl -s --noproxy '*' http://fake-node.slicc.internal:8080/raw",
      'old-cdp-raw'
    );
    assert.deepEqual(raw, { code: '0', out: 'raw 127.0.0.1:8080 /raw' });
    const after = await fakeRow(page);
    assert.equal(after.browsers, undefined, JSON.stringify(after));
    assert.equal(after.note, CDP_NOTE);
    assert.deepEqual(
      after.folders.map((f) => f.source),
      ['fake-node/proj']
    );
    await run(page, 'mkdir -p /mnt/proj && mount -t hostfs fake-node/proj /mnt/proj');
    await page.until(() => globalThis.hostfsGrants.length > 0);
    const kinds = await page.evaluate(() =>
      globalThis.fakeNodeLog.filter((m) => m.kind).map((m) => m.kind)
    );
    assert.ok(!kinds.includes('cdp'), JSON.stringify(kinds));
    if (version) {
      await page.until(() => {
        const walk = (root) =>
          [...root.querySelectorAll('*')].flatMap((el) => [
            ...(el.matches('[data-note]') ? [el.textContent] : []),
            ...(el.shadowRoot ? walk(el.shadowRoot) : []),
          ]);
        document.querySelector('slicc-app').show('network');
        return walk(document).some((text) => text.includes('Update slicc to 1.47.3'));
      });
      await shoot(page, 'network-cli-cdp-min', { show: 'network', target: '[data-note]' });
    }
    assert.deepEqual(page.errors, []);
  });
}

test('a local node’s HELLO kernel port sets SLICC_PAGE_LOOPBACK: 80 or none is the default, 17180 adds :17180, in login shells at once, in every program after a reload, and after storage is cleared', async (t) => {
  const page = await chrome.page(t);
  await page.init('() => { globalThis.sliccKernelDebug = true; }');
  await boot(page);
  const loopback = async (flag) => {
    await page.until(() => typeof globalThis.sliccKernelClient === 'function');
    return page.evaluate(async (flag) => {
      const client = await globalThis.sliccKernelClient();
      const line = 'echo "$SLICC_PAGE_LOOPBACK $SLICC_PAGE_LOOPBACK_URL"';
      const { stdout } = await client.run(['bash', flag, line], { cwd: '/' });
      return stdout.trim();
    }, flag);
  };
  const stored = (port) =>
    page.until((port) => localStorage.getItem('slicc-kernel-port') === port, port);
  const DEFAULT = 'kernel.localhost http://{port}.kernel.localhost';
  const SPARE = 'kernel.localhost:17180 http://{port}.kernel.localhost:17180';

  await page.evaluate(fakeNode, KEY);
  await page.until(() =>
    document
      .querySelector('slicc-app')
      .model.network.status()
      .links?.devices.some((d) => d.state === 'connected')
  );
  await stored('80');
  assert.equal(await loopback('-lc'), DEFAULT);
  assert.equal(await loopback('-c'), DEFAULT);

  await page.evaluate(fakeNode, KEY, { kernel: { port: 17180 } });
  await stored('17180');
  await page.until(async () => {
    const etc = await (await navigator.storage.getDirectory()).getDirectoryHandle('etc');
    const dir = await etc.getDirectoryHandle('profile.d');
    return dir.getFileHandle('slicc-kernel.sh').then(
      () => true,
      () => false
    );
  });
  assert.equal(await loopback('-lc'), SPARE);
  assert.equal(await loopback('-c'), DEFAULT);

  await page.reload();
  await ready(page);
  assert.equal(await loopback('-c'), SPARE);
  assert.equal(await loopback('-lc'), SPARE);

  await page.evaluate(fakeNode, KEY, { kernel: { port: 80 } });
  await stored('80');
  await page.until(async () => {
    const etc = await (await navigator.storage.getDirectory()).getDirectoryHandle('etc');
    const dir = await etc.getDirectoryHandle('profile.d');
    const file = await (await dir.getFileHandle('slicc-kernel.sh')).getFile();
    return !(await file.text()).includes('17180');
  });
  assert.equal(await loopback('-lc'), DEFAULT);

  await page.evaluate(fakeNode, KEY, { kernel: { port: 17180 } });
  await stored('17180');
  await page.evaluate(fakeNode, KEY);
  await stored('80');
  assert.equal(await loopback('-lc'), DEFAULT);

  await page.evaluate(fakeNode, KEY, { kernel: { port: 17180 } });
  await stored('17180');
  await page.evaluate(() => localStorage.removeItem('slicc-kernel-port'));
  await page.reload();
  await ready(page);
  assert.equal(await loopback('-c'), DEFAULT);
  assert.equal(await loopback('-lc'), SPARE);
  await page.evaluate(fakeNode, KEY, { kernel: { port: 80 } });
  await stored('80');
  assert.equal(await loopback('-lc'), DEFAULT);
});
