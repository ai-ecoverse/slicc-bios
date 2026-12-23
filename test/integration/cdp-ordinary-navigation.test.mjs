import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { after, test } from 'node:test';
import { boot } from './bios.mjs';
import { devtools, launch } from './chrome.mjs';

const chrome = await launch({
  tools: false,
  args: [
    '--remote-allow-origins=*',
    '--host-resolver-rules=MAP first.test 127.0.0.1,MAP second.test 127.0.0.1',
  ],
});
const fixture = createServer((req, res) => {
  const { pathname } = new URL(req.url, 'http://first.test');
  const next = destination(pathname);
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
  res.end(
    `<!doctype html><title>Ordinary</title><a style="position:fixed;inset:0" href="${next}">Next</a>`
  );
});
await new Promise((resolve) => fixture.listen(0, '127.0.0.1', resolve));
const first = `http://first.test:${fixture.address().port}`;
function destination(path) {
  const host = path.endsWith('/cross') ? 'second.test' : 'first.test';
  return `http://${host}:${fixture.address().port}/next${path}`;
}
after(async () => {
  await chrome.close();
  await new Promise((resolve) => fixture.close(resolve));
});

async function connect(browser, targetId) {
  const { devtoolsConnection } = await import(new URL('cdp.js', location.href).href);
  const { guardProtected } = await import(new URL('guard.js', location.href).href);
  const connection = guardProtected(await devtoolsConnection(browser), location.origin, new Map(), {
    kind: 'devtools',
  });
  let next = 0;
  function send(method, params, sessionId) {
    const id = ++next;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`no reply to ${method} in 8s`)), 8000);
      connection.onmessage = (text) => {
        const msg = JSON.parse(text);
        if (msg.id !== id) return;
        clearTimeout(timer);
        if (msg.error) reject(new Error(`${method}: ${msg.error.code} ${msg.error.message}`));
        else resolve(msg.result);
      };
      connection.send(JSON.stringify({ id, method, params, sessionId }));
    });
  }
  const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
  const call = (method, params = {}) => send(method, params, sessionId);
  await call('Page.enable');
  await call('Runtime.enable');
  const doc = async () =>
    (
      await call('Runtime.evaluate', {
        expression: '[location.href, performance.timeOrigin]',
        returnByValue: true,
      })
    ).result.value;
  window.ordinaryClient = {
    doc,
    async after(mode, url) {
      if (mode === 'navigate') {
        const { errorText } = await call('Page.navigate', { url });
        if (errorText) throw new Error(errorText);
      } else if (mode === 'reload') await call('Page.reload');
      else if (mode === 'click') {
        for (const type of ['mousePressed', 'mouseReleased'])
          await call('Input.dispatchMouseEvent', {
            type,
            button: 'left',
            clickCount: 1,
            x: 12,
            y: 12,
          });
      } else {
        const { entries, currentIndex } = await call('Page.getNavigationHistory');
        const previous = entries[currentIndex - 1];
        if (previous?.url !== url) throw new Error(`previous entry was ${previous?.url}`);
        await call('Page.navigateToHistoryEntry', { entryId: previous.id });
      }
      return doc();
    },
  };
}

test('a direct CDP client reads the destination immediately after an ordinary navigation', async (t) => {
  const page = await chrome.page(t);
  await boot(page, undefined, { tools: false });
  const tab = await page.tab();
  const seed = `${first}/seed`;
  await tab.goto(seed);
  const { targetInfos } = await chrome.cdp.send('Target.getTargets');
  const seeds = targetInfos.filter((target) => target.type === 'page' && target.url === seed);
  assert.equal(seeds.length, 1, 'one ordinary seed tab');
  await page.evaluate(connect, (await devtools(chrome)).browser, seeds[0].targetId);
  for (const mode of ['navigate', 'reload', 'click', 'history'])
    await t.test(mode, async () => {
      for (const kind of ['same', 'cross']) {
        const path = `/${mode}/${kind}`;
        const source = first + path;
        const url = mode === 'reload' ? source : destination(path);
        if (mode === 'history') await tab.goto(url);
        await tab.goto(source);
        const old = await page.within(
          15000,
          async (source) => {
            const [at, generation] = await window.ordinaryClient.doc();
            if (at !== source) throw new Error(`expected ordinary source, saw ${at}`);
            return generation;
          },
          source
        );
        let [landed, generation] = await page.evaluate(
          (mode, url) => window.ordinaryClient.after(mode, url),
          mode,
          url
        );
        if (mode === 'click' && generation === old)
          [landed, generation] = await page.within(
            15000,
            async (old) => {
              const read = await window.ordinaryClient.doc();
              if (read[1] === old) throw new Error(`still reading ${read[0]} after the click`);
              return read;
            },
            old
          );
        assert.equal(landed, url, `${mode} reached the destination`);
        assert.notEqual(generation, old, `${mode} left the original document`);
      }
    });
});
