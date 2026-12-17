import assert from 'node:assert/strict';
import { createInterface } from 'node:readline';
import { test } from 'node:test';
import { boot, ready } from './bios.mjs';
import { debuggerUrl, devtools, launch } from './chrome.mjs';
import { attach } from './cli.mjs';
import { cdpNode, chrome, cli, fakeRow, shell } from './link-fixture.mjs';

test('the real slicc CLI shares another browser over cdp: the 9222 facade reaches it as <device>/<browser>, a walk to seven’s origin never loads there, and the agent keeps the walked tab', {
  skip: !cli,
}, async (t) => {
  const other = await launch({ vault: false });
  const { port: debugPort } = await devtools(other);
  t.after(() => other.close());
  await debuggerUrl(debugPort);
  const page = await chrome.page(t);
  await boot(page);
  await ready(page);
  const node = attach(
    cli,
    [
      '--signal',
      'stdio',
      '--name',
      'ref-node',
      '--no-kernel',
      '--cdp-extra',
      `http://127.0.0.1:${debugPort}`,
    ],
    { stdio: ['pipe', 'pipe', 'inherit'] }
  );
  t.after(() => node.kill());
  await page.expose('sliccLinkSend', (message) => node.stdin.write(`${JSON.stringify(message)}\n`));
  createInterface({ input: node.stdout }).on('line', (line) =>
    page.evaluate((line) => globalThis.sliccLinkReceive(line), line).catch(() => {})
  );
  await page.until(() =>
    document
      .querySelector('slicc-app')
      .model.network.status()
      .links?.devices.some((d) => d.state === 'connected')
  );
  const listed = await shell(
    page,
    "curl -s 'http://127.0.0.1:9222/json/list?runtime=nope'",
    'cdp-nope'
  );
  const runtime = /ref-node\/[A-Za-z0-9._-]+/.exec(listed.out)?.[0];
  assert.ok(runtime, listed.out);
  const pages = await shell(
    page,
    `curl -sf 'http://127.0.0.1:9222/json/list?runtime=${runtime}' | jq -r '.[].url'`,
    'cdp-list'
  );
  assert.equal(pages.code, '0', pages.out);
  assert.match(pages.out, /about:blank/);
  const driven = await shell(
    page,
    `{ playwright-cli --runtime ${runtime} open 'data:text/html,<title>linked-browser</title>' > /dev/null && playwright-cli --runtime ${runtime} eval 'document.title'; playwright-cli --runtime ${runtime} close > /dev/null; }`,
    'cdp-driven'
  );
  assert.match(driven.out, /linked-browser/);
  const own = new URL(chrome.url).origin;
  const opened = await shell(
    page,
    `playwright-cli --runtime ${runtime} open '${own}/' 2>&1; echo "open $?"`,
    'cdp-own-open'
  );
  assert.doesNotMatch(opened.out, /open 0$/, opened.out);
  const walked = await shell(
    page,
    `{ playwright-cli --runtime ${runtime} open 'data:text/html,<title>start</title>' > /dev/null; playwright-cli --runtime ${runtime} eval 'location.href = ${JSON.stringify(`${own}/`)}' > /dev/null 2>&1; for i in $(seq 1 15); do s=$(playwright-cli --runtime ${runtime} eval 'location.href' 2>&1); case "$s" in *'<title>start</title>'*) ;; *) break ;; esac; done; echo "$s"; }`,
    'cdp-own-walk'
  );
  assert.ok(!walked.out.includes(own), walked.out);
  assert.match(
    walked.out,
    /data:text\/html,<title>start<\/title>|slicc: refused:/,
    `the walk to seven’s origin was blocked, and the walked tab stays on its page or is refused: ${walked.out}`
  );
  const frames = async () => {
    const seen = [];
    for (const tab of await fetch(`http://127.0.0.1:${debugPort}/json/list`).then((r) =>
      r.json()
    )) {
      if (tab.type !== 'page') continue;
      const frame = await new Promise((resolve, reject) => {
        const socket = new WebSocket(tab.webSocketDebuggerUrl);
        const timer = setTimeout(() => {
          socket.close();
          reject(new Error(`Page.getFrameTree on ${tab.url}: no answer in 10 s`));
        }, 10000);
        socket.onopen = () => socket.send(JSON.stringify({ id: 1, method: 'Page.getFrameTree' }));
        socket.onmessage = ({ data }) => {
          const answer = JSON.parse(data);
          if (answer.id !== 1) return;
          clearTimeout(timer);
          socket.close();
          resolve(answer.result?.frameTree?.frame ?? {});
        };
        socket.onerror = () => {
          clearTimeout(timer);
          reject(new Error(`Page.getFrameTree on ${tab.url}: the socket failed`));
        };
      });
      seen.push({ url: tab.url, frame: frame.url, unreachable: frame.unreachableUrl ?? null });
    }
    return seen;
  };
  const after = await frames();
  assert.ok(
    after.every((tab) => !tab.frame?.startsWith(own)),
    `seven’s document never committed in the linked browser: ${JSON.stringify(after)}`
  );
  const errored = after.some(
    (tab) => tab.frame?.startsWith('chrome-error:') && tab.unreachable?.startsWith(own)
  );
  const reach = errored ? 'tab-new' : 'goto';
  const kept = await shell(
    page,
    `{ playwright-cli --runtime ${runtime} ${reach} 'data:text/html,<title>after-walk</title>' > /dev/null 2>&1; echo "goto $?"; playwright-cli --runtime ${runtime} eval 'document.title' 2>&1; echo "eval $?"; playwright-cli --runtime ${runtime} reload > /dev/null 2>&1; echo "reload $?"; playwright-cli --runtime ${runtime} close > /dev/null 2>&1; echo "close $?"; }`,
    'cdp-after-walk'
  );
  assert.match(
    kept.out,
    /^goto 0\n[\s\S]*after-walk[\s\S]*\neval 0\nreload 0\nclose 0$/,
    `after the walk the agent drives ${errored ? 'an explicit new tab, since the walked tab is on the blocked error page' : 'the walked tab'}: ${kept.out}`
  );
  const looked = [];
  for (const tab of await fetch(`http://127.0.0.1:${debugPort}/json/list`).then((r) => r.json())) {
    if (tab.type !== 'page') continue;
    looked.push(
      await new Promise((resolve, reject) => {
        const socket = new WebSocket(tab.webSocketDebuggerUrl);
        let seen = 'nothing';
        const timer = setTimeout(() => {
          socket.close();
          reject(
            new Error(`Runtime.evaluate on ${tab.url}: no answer in 10 s; it answered ${seen}`)
          );
        }, 10000);
        socket.onopen = () =>
          socket.send(
            JSON.stringify({
              id: 1,
              method: 'Runtime.evaluate',
              params: {
                expression: 'JSON.stringify([location.href, origin])',
                returnByValue: true,
              },
            })
          );
        socket.onmessage = ({ data }) => {
          seen = String(data);
          const answer = JSON.parse(data);
          if (answer.id !== 1) return;
          clearTimeout(timer);
          socket.close();
          resolve(answer.result?.result?.value ?? seen);
        };
        socket.onerror = () => {
          clearTimeout(timer);
          reject(new Error(`Runtime.evaluate on ${tab.url}: the socket failed`));
        };
      })
    );
  }
  assert.ok(
    !looked.some((seen) => seen.includes(`"${own}"`) || seen.startsWith(`["${own}`)),
    `seven’s document never loaded there, read without a guard: ${looked.join(' ')}`
  );
  const hidden = await shell(
    page,
    `curl -s 'http://127.0.0.1:9222/json/list?runtime=${runtime}'`,
    'cdp-own-list'
  );
  assert.doesNotMatch(hidden.out, new RegExp(own.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
});

for (const version of ['1.47.3', 'dev', '1.47.4-0.20261021120000-abc123def456']) {
  test(`a node that offers cdp with ${version} in its HELLO shares its browsers on its device row and the 9222 facade, and a browsers update replaces them`, async (t) => {
    const page = await chrome.page(t);
    await boot(page);
    await ready(page);
    await cdpNode(page, version);
    const row = await fakeRow(page);
    assert.deepEqual(row.browsers, [{ runtime: 'fake-node/chrome', name: 'Chrome' }]);
    assert.equal(row.note, undefined);
    const listed = await shell(
      page,
      "curl -s 'http://127.0.0.1:9222/json/list?runtime=nope'",
      'new-cdp-nope'
    );
    assert.match(listed.out, /fake-node\/chrome/);
    await page.evaluate(() =>
      globalThis.fakeNodeOpen(2, { kind: 'browsers', browsers: [{ id: 'edge', name: 'Edge' }] })
    );
    await page.until(
      () =>
        document
          .querySelector('slicc-app')
          .model.network.status()
          .links?.devices.find((d) => d.state === 'connected')?.browsers?.[0]?.runtime ===
        'fake-node/edge'
    );
    assert.deepEqual(page.errors, []);
  });
}
