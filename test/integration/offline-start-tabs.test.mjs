import assert from 'node:assert/strict';
import { once } from 'node:events';
import { request } from 'node:http';
import { createServer } from 'node:https';
import { after, test } from 'node:test';
import { ready } from './bios.mjs';
import { launch, options } from './chrome.mjs';
import { certificate } from './real-extension.mjs';

const MOUNTS = [
  { origin: 'https://seven.sliccy.ai', bios: '/' },
  { origin: 'https://www.sliccy.ai', bios: '/7/' },
];
const NOTES = 'slicc-test-opened';

const front = createServer(await certificate(), (req, res) => {
  const { host, pathname } = new URL(req.url, `https://${req.headers.host}`);
  const shared = host === 'www.sliccy.ai';
  if (shared && pathname === '/7') return res.writeHead(301, { location: '/7/' }).end();
  const mounted = shared ? pathname.startsWith('/7/') : host === 'seven.sliccy.ai';
  if (!mounted && !pathname.startsWith('/fonts/')) return res.writeHead(404).end();
  const upstream = new URL(chrome.url);
  const path = shared && mounted ? req.url.slice(2) : req.url;
  const headers = { ...req.headers, host: upstream.host };
  const { hostname, port } = upstream;
  const proxied = request({ hostname, port, path, method: req.method, headers }, (answer) => {
    const scope = pathname === '/7/sw.js' ? { 'service-worker-allowed': '/' } : {};
    res.writeHead(answer.statusCode, { ...answer.headers, ...scope });
    answer.pipe(res);
  });
  proxied.on('error', () => res.destroy());
  req.pipe(proxied);
});
front.listen(0, '127.0.0.1');
await once(front, 'listening');
const { port } = front.address();

const chrome = await launch({
  tools: false,
  vault: false,
  timeout: 120000,
  args: [
    '--ignore-certificate-errors',
    '--no-proxy-server',
    `--host-resolver-rules=MAP *.sliccy.ai 127.0.0.1:${port}, MAP * ~NOTFOUND, EXCLUDE 127.0.0.1`,
  ],
});

async function serve() {
  front.listen(port, '127.0.0.1');
  await once(front, 'listening');
}

async function unplug() {
  await chrome.cdp.send('Fetch.disable');
  if (!front.listening) return;
  const closed = once(front, 'close');
  front.close();
  front.closeAllConnections();
  await closed;
}

async function plug() {
  const patterns = options.intercept.map((remote) => ({ urlPattern: `${remote}*` }));
  await chrome.cdp.send('Fetch.enable', { patterns });
  if (!front.listening) await serve();
}

after(async () => {
  await unplug();
  await chrome.close();
});

const opened = (page) =>
  page.evaluate((key) => JSON.parse(sessionStorage.getItem(key) ?? '[]'), NOTES);

async function open(page, url) {
  await page.evaluate((key) => sessionStorage.removeItem(key), NOTES);
  await page.goto(url);
}

async function says(page) {
  await page.until(() => !!document.querySelector('main[data-offline]')?.checkVisibility());
  assert.match(
    await page.evaluate(() => document.querySelector('main[data-offline]').textContent.trim()),
    /^SLICC needs a connection\s+You’re offline/
  );
}

const append = (page, path, tail) =>
  page.evaluate(
    async (path, tail) => {
      let dir = await navigator.storage.getDirectory();
      const names = path.split('/');
      const name = names.pop();
      for (const part of names) dir = await dir.getDirectoryHandle(part);
      const handle = await dir.getFileHandle(name);
      const text = await (await handle.getFile()).text();
      const writable = await handle.createWritable();
      await writable.write(text + tail);
      await writable.close();
    },
    path,
    tail
  );

for (const { origin, bios } of MOUNTS) {
  test(`${origin}${bios} without any network: opening SLICC and Reload start the installed version with the address’s # parts; a changed /os/ page or a missing install ends on a page that says SLICC needs a connection, whose Try again repairs SLICC once its site is back`, {
    timeout: 20 * 60 * 1000,
  }, async (t) => {
    await plug();
    const page = await chrome.page(t);
    await page.init(`() => {
      const seen = JSON.parse(sessionStorage.getItem('${NOTES}') ?? '[]');
      seen.push(location.href.slice(location.origin.length));
      sessionStorage.setItem('${NOTES}', JSON.stringify(seen));
    }`);
    await page.goto(`${origin}${bios}`);
    await ready(page, undefined, { tools: false });
    await page.within(5 * 60 * 1000, () =>
      document.querySelector('slicc-app')?.model.updates.ready()
    );

    await unplug();
    await t.test('opening SLICC keeps a pairing link', async () => {
      await open(page, `${origin}${bios}#slicc-pair=offline&keep=1`);
      await ready(page, undefined, { tools: false });
      assert.deepEqual(await opened(page), ['/os/#slicc-pair=offline&keep=1']);
    });

    await t.test('Reload starts it again', async () => {
      await page.evaluate(() => {
        window.stale = true;
        void document.querySelector('slicc-app').model.updates.act('bios', 'reload');
      });
      await page.until(() => !window.stale && location.pathname === '/os/');
      await ready(page, undefined, { tools: false });
      assert.equal((await opened(page)).at(-1), '/os/');
    });

    await t.test('a guest link reaches its page', async () => {
      const seat = `#seat=${encodeURIComponent(`${origin}/join/g1`)}`;
      await open(page, `${origin}${bios}${seat}`);
      await page.until(() => location.pathname === '/os/join.html');
      const [first, second] = await opened(page);
      assert.deepEqual([first, second], [`/os/${seat}`, `/os/join.html${seat}`]);
    });

    await t.test('a changed /os/ page isn’t started, from either address', async () => {
      await append(page, 'os/index.html', '<!-- changed -->');
      for (const [from, to] of [
        [bios, bios],
        ['/os/', `${bios}?restore`],
        [bios, bios],
        ['/os/', `${bios}?restore`],
      ]) {
        await open(page, `${origin}${from}#keep=1`);
        await says(page);
        assert.deepEqual(await opened(page), [`${to}#keep=1`]);
      }
      await page.screenshot(new URL('needs-connection.png', page.dir));
    });

    await t.test('Try again puts the page back once SLICC’s site answers', async () => {
      await serve();
      await page.evaluate(() => {
        document.querySelector('main[data-offline] button').click();
      });
      await ready(page, undefined, { tools: false });
      assert.equal(await page.evaluate(() => location.pathname), '/os/');
      await unplug();
      await open(page, `${origin}${bios}`);
      await ready(page, undefined, { tools: false });
      assert.deepEqual(await opened(page), ['/os/']);
    });

    await t.test('a missing install says so', async () => {
      await open(page, `${origin}${bios}?restore`);
      await says(page);
      await page.until(async () => {
        const root = await navigator.storage.getDirectory();
        for await (const name of root.keys())
          if (['os', 'node_modules', 'var'].includes(name))
            await root.removeEntry(name, { recursive: true });
        return true;
      });
      await open(page, `${origin}${bios}`);
      await says(page);
    });
  });
}
