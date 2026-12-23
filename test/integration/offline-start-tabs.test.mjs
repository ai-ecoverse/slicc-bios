import assert from 'node:assert/strict';
import { once } from 'node:events';
import { request } from 'node:http';
import { createServer } from 'node:https';
import { after, test } from 'node:test';
import { INSTALLER_NAME } from '../../src/seed/writers.js';
import { ready, watch } from './bios.mjs';
import { launch } from './chrome.mjs';
import { certificate } from './real-extension.mjs';
import { noteWorkers, startsPrograms } from './strict-workers-fixture.mjs';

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

let down = () => false;

chrome.cdp.on(({ method, params }) => {
  if (method !== 'Fetch.requestPaused' || !down(params.request.url)) return;
  const { requestId } = params;
  chrome.cdp
    .send('Fetch.failRequest', { requestId, errorReason: 'InternetDisconnected' })
    .catch(() => {});
});

async function unplug() {
  down = () => true;
  if (!front.listening) return;
  const closed = once(front, 'close');
  front.close();
  front.closeAllConnections();
  await closed;
}

async function plug() {
  down = () => false;
  if (front.listening) return;
  front.listen(port, '127.0.0.1');
  await once(front, 'listening');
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

const tryAgain = (page) =>
  page.evaluate(() => {
    document.querySelector('main[data-offline] button').click();
  });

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
    await noteWorkers(page);
    await page.goto(`${origin}${bios}`);
    await ready(page, undefined, { tools: false });
    await startsPrograms(page, `${origin}${bios} the first start`);
    await page.within(5 * 60 * 1000, () =>
      document.querySelector('slicc-app')?.model.updates.ready()
    );

    await unplug();
    await t.test('opening SLICC keeps a pairing link', async () => {
      await open(page, `${origin}${bios}#slicc-pair=offline&keep=1`);
      await ready(page, undefined, { tools: false });
      assert.deepEqual(await opened(page), ['/os/#slicc-pair=offline&keep=1']);
      await startsPrograms(page, `${origin}${bios} opened without any network`);
    });

    await t.test('Reload starts it again', async () => {
      await page.evaluate(() => {
        window.stale = true;
        void document.querySelector('slicc-app').model.updates.act('bios', 'reload');
      });
      await page.until(() => !window.stale && location.pathname === '/os/');
      await ready(page, undefined, { tools: false });
      assert.equal((await opened(page)).at(-1), '/os/');
      await startsPrograms(page, `${origin}${bios} reloaded without any network`);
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
      await plug();
      await tryAgain(page);
      await ready(page, undefined, { tools: false });
      assert.equal(await page.evaluate(() => location.pathname), '/os/');
      await unplug();
      await open(page, `${origin}${bios}`);
      await ready(page, undefined, { tools: false });
      assert.deepEqual(await opened(page), ['/os/']);
    });

    await t.test('a missing install says so, and Try again boots it once online', async () => {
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
      await plug();
      await tryAgain(page);
      await ready(page, undefined, { tools: false });
      assert.equal(await page.evaluate(() => location.pathname), '/os/');
    });
  });
}

async function holdInstaller(page, origin) {
  chrome.overrides.set('/hold.html', '<!doctype html><title>hold</title>');
  const other = await page.tab();
  await other.goto(`${origin}/hold.html`);
  await other.evaluate((name) => {
    window.installer = new SharedWorker('/installer.js', name).port;
  }, INSTALLER_NAME);
  await page.send('Page.bringToFront');
  return () =>
    other.evaluate(
      () =>
        new Promise((resolve, reject) => {
          window.installer.onmessage = ({ data }) =>
            'error' in data ? reject(new Error(data.error)) : resolve(data.result.born);
          window.installer.postMessage({ id: 1, op: 'hello' });
        })
    );
}

for (const [what, host, error] of [
  ['npm', 'https://registry.npmjs.org/', /^Failed to fetch$/],
  ['the unpacker', 'https://cdn.jsdelivr.net/', /^Failed to fetch dynamically imported module: /],
]) {
  test(`a first install whose installer can’t reach ${what} says so, and Try again finishes it with the same installer once it can`, {
    timeout: 10 * 60 * 1000,
  }, async (t) => {
    await plug();
    const page = await chrome.page(t);
    const [{ origin }] = MOUNTS;
    const born = await holdInstaller(page, origin);
    const first = await born();
    const steps = await watch(page);
    down = (url) => url.startsWith(host);
    await page.goto(`${origin}/`);
    await page.until(
      () => document.querySelector('[data-step="packages"]')?.dataset.state === 'failed'
    );
    assert.match(steps.texts('packages').at(-1), error);
    down = () => false;
    await page.evaluate(() => document.querySelector('.retry:not([hidden])').click());
    await ready(page, undefined, { tools: false });
    assert.match(steps.texts('packages').at(-1), /^\d+\/\d+ downloaded from npm/);
    assert.equal(await born(), first, 'the same installer ran both times');
  });
}
