import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { after, test } from 'node:test';
import { boot } from './bios.mjs';
import { devtools as boundPort, debuggerUrl, launch } from './chrome.mjs';
import { countColor, decodePng } from './png.mjs';

const TOP_COLOR = [0, 128, 96];
const VAULT_COLOR = [255, 0, 255];
const SEVEN_COLOR = [255, 191, 0];
const MARKS = ['VAULT-TITLE-MARK', 'VAULT-SECRET-MARK', 'SEVEN-TITLE-MARK', 'SEVEN-DOC-MARK'];
const rgb = ([r, g, b]) => `rgb(${r},${g},${b})`;

const stand = createServer((req, res) => {
  const { pathname } = new URL(req.url, `http://${req.headers.host}`);
  const at = (host, path) => `http://${host}.sliccy.ai:${stand.address().port}${path}`;
  const frame = (src, left) =>
    `<iframe src="${src}" style="position:fixed;left:${left}px;top:120px;width:200px;height:120px;border:0"></iframe>`;
  const pages = {
    '/framed': `<!doctype html><title>MIXED-TOP</title><script>addEventListener('load',()=>{document.title='MIXED-READY'})</script><body style="margin:0;background:${rgb(TOP_COLOR)}"><h1>Top</h1>${frame(at('vault', '/vault?code=VAULT-SECRET-MARK'), 40)}${frame(at('seven', '/seven'), 300)}`,
    '/vault': `<!doctype html><title>VAULT-TITLE-MARK</title><body style="margin:0;background:${rgb(VAULT_COLOR)}"><input value="VAULT-SECRET-MARK">`,
    '/seven': `<!doctype html><title>SEVEN-TITLE-MARK</title><body style="margin:0;background:${rgb(SEVEN_COLOR)}"><p>SEVEN-DOC-MARK</p>`,
  };
  res.writeHead(pages[pathname] ? 200 : 404, { 'content-type': 'text/html' });
  res.end(pages[pathname] ?? 'missing');
});
await new Promise((resolve) => stand.listen(0, '127.0.0.1', resolve));
const SITE = (host) => `http://${host}.sliccy.ai:${stand.address().port}`;
const TOP = `${SITE('echo')}/framed?next=${encodeURIComponent(`${SITE('seven')}/seven?n=nested`)}`;
const chrome = await launch({
  args: ['--remote-allow-origins=*', '--host-resolver-rules=MAP *.sliccy.ai 127.0.0.1'],
});
const { port } = await boundPort(chrome);
const browser = await debuggerUrl(port);
after(() => {
  chrome.close();
  stand.close();
});

async function guarded(page) {
  await page.evaluate(async (url) => {
    const { guardProtected } = await import(new URL('guard.js', location.href).href);
    const { devtoolsConnection } = await import(new URL('cdp.js', location.href).href);
    const connection = guardProtected(await devtoolsConnection(url), location.origin, new Map(), {
      kind: 'devtools',
    });
    const pending = new Map();
    const seen = [];
    let next = 0;
    connection.onmessage = (text) => {
      const message = JSON.parse(text);
      seen.push(text);
      pending.get(message.id)?.(message);
      pending.delete(message.id);
    };
    window.mixed = {
      seen,
      send: (method, params = {}, sessionId) =>
        new Promise((resolve) => {
          const id = ++next;
          const timer = setTimeout(() => {
            pending.delete(id);
            resolve({ error: { message: `${method} got no answer through the guard` } });
          }, 20000);
          pending.set(id, (message) => {
            clearTimeout(timer);
            resolve(message);
          });
          connection.send(
            JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) })
          );
        }),
    };
  }, browser);
  return (method, params, sessionId) =>
    page.evaluate(([m, p, s]) => window.mixed.send(m, p, s), [method, params, sessionId]);
}

test('a page that embeds the vault and seven stays drivable, its screenshot paints both frames over, and nothing of theirs reaches the program', async (t) => {
  const page = await chrome.page(t);
  await boot(page);
  const { targetId } = await chrome.cdp.send('Target.createTarget', { url: TOP });
  t.after(() => chrome.cdp.send('Target.closeTarget', { targetId }));
  const send = await guarded(page);
  await page.within(
    15000,
    async (id) => {
      const answer = await window.mixed.send('Target.getTargetInfo', { targetId: id });
      return answer.result?.targetInfo?.title === 'MIXED-READY';
    },
    targetId
  );
  const attached = await send('Target.attachToTarget', { targetId, flatten: true });
  const sessionId = attached.result?.sessionId;
  assert.ok(sessionId, `the mixed tab can be attached: ${JSON.stringify(attached.error)}`);
  for (const method of ['Page.enable', 'Runtime.enable'])
    assert.equal((await send(method, {}, sessionId)).error, undefined, `${method} on the page`);
  await page.within(
    15000,
    async (session) => {
      const ready = { expression: 'document.readyState', returnByValue: true };
      const answer = await window.mixed.send('Runtime.evaluate', ready, session);
      return answer.result?.result?.value === 'complete';
    },
    sessionId
  );
  const reads = {
    tree: await send('Page.getFrameTree', {}, sessionId),
    dom: await send('DOM.getDocument', { depth: -1, pierce: true }, sessionId),
    snapshot: await send('DOMSnapshot.captureSnapshot', { computedStyles: [] }, sessionId),
    script: await send('Runtime.evaluate', { expression: 'document.body.innerHTML' }, sessionId),
    archive: await send('Page.captureSnapshot', {}, sessionId),
    pdf: await send('Page.printToPDF', {}, sessionId),
    targets: await send('Target.getTargets'),
  };
  const { frame, childFrames = [] } = reads.tree.result?.frameTree ?? {};
  assert.equal(frame?.url, TOP, 'the page reads back its own address whole');
  assert.deepEqual(
    childFrames.map((child) => child.frame.url).sort(),
    [SITE('seven'), SITE('vault')],
    'each protected frame shows only its origin'
  );
  assert.match(reads.script.error?.message ?? '', /^slicc: refused: /, 'no script on the page');
  assert.match(reads.archive.error?.message ?? '', /^slicc: refused: /, 'no page archive');
  assert.match(
    reads.pdf.error?.message ?? '',
    /^slicc: refused: /,
    'no PDF that needs painting over'
  );
  assert.equal((await send('Page.bringToFront', {}, sessionId)).error, undefined);
  const click = (x, y) => ({ type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
  const inside = await send('Input.dispatchMouseEvent', click(140, 180), sessionId);
  assert.match(inside.error?.message ?? '', /^slicc: refused: /, 'no click lands in the vault');
  const outside = await send('Input.dispatchMouseEvent', click(5, 5), sessionId);
  assert.equal(outside.error, undefined, 'a click on the page itself passes');
  const shot = await send('Page.captureScreenshot', { format: 'png' }, sessionId);
  assert.ok(shot.result?.data, `the page can be shot: ${JSON.stringify(shot.error)}`);
  const image = decodePng(Buffer.from(shot.result.data, 'base64'));
  const colors = {
    top: countColor(image, TOP_COLOR),
    vault: countColor(image, VAULT_COLOR),
    seven: countColor(image, SEVEN_COLOR),
  };
  assert.ok(colors.top > 2000, `the ordinary page is visible: ${JSON.stringify(colors)}`);
  assert.deepEqual({ vault: colors.vault, seven: colors.seven }, { vault: 0, seven: 0 });
  const everything = JSON.stringify({ reads, seen: await page.evaluate(() => window.mixed.seen) });
  assert.deepEqual(
    MARKS.filter((mark) => everything.includes(mark)),
    [],
    'no title, field, text or URL of either frame reached the program'
  );
  assert.equal(
    everything.includes('/vault?'),
    false,
    'the vault frame’s URL never left its origin'
  );
});
