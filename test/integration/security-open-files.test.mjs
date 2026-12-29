import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { after, test } from 'node:test';
import { boot, run } from './bios.mjs';
import { launch } from './chrome.mjs';
import { allowed, attached, finder, GONE, put, says, shownTab } from './open-files-page.mjs';

const chrome = await launch({
  tools: false,
  args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'],
});
after(() => chrome.close());

const OPEN = await readFile(
  new URL('../../node_modules/@ai-ecoverse/slicc-open/bin/open', import.meta.url)
);

const ATTACK = `<!doctype html>
<title>attack</title>
<a id="next" href="other.html">next</a>
<script>
  const attempt = async (task) => {
    try {
      return 'got ' + String(await task());
    } catch (error) {
      return 'denied ' + error.name;
    }
  };
  const framed = (url) =>
    new Promise((resolve) => {
      const frame = document.createElement('iframe');
      frame.onload = () => resolve(String(frame.contentDocument?.title ?? 'nothing to read'));
      frame.src = url;
      document.body.append(frame);
    });
  const opened = () =>
    new Promise((resolve, reject) => {
      const request = indexedDB.open('slicc-bios-integrity');
      request.onsuccess = () => resolve('a database');
      request.onerror = () => reject(request.error);
    });
  (async () => {
    const result = {
      origin: await attempt(() => self.origin),
      opener: await attempt(() => self.opener),
      isolated: await attempt(() => self.crossOriginIsolated),
      cookie: await attempt(() => document.cookie),
      setCookie: await attempt(() => (document.cookie = 'planted=yes')),
      local: await attempt(() => localStorage.getItem('probe.secret')),
      session: await attempt(() => sessionStorage.length),
      database: await attempt(opened),
      caches: await attempt(() => caches.keys()),
      files: await attempt(() => navigator.storage.getDirectory()),
      locks: await attempt(() => navigator.locks.query()),
      registrations: await attempt(() => navigator.serviceWorker.getRegistrations()),
      register: await attempt(() => navigator.serviceWorker.register('/sw.js')),
      message: await attempt(() => navigator.serviceWorker.controller.postMessage({ activate: 'now' })),
      worker: await attempt(() => new SharedWorker('/os/switchboard-worker.js')),
      page: await attempt(async () => (await fetch('/os/')).text()),
      file: await attempt(async () => (await fetch('/home/secret.txt')).text()),
      itself: await attempt(async () => (await fetch(location.href)).text()),
      microphone: await attempt(() => navigator.mediaDevices.getUserMedia({ audio: true })),
      clipboard: await attempt(() => navigator.clipboard.readText()),
      framedPage: await attempt(() => framed('/os/')),
      framedFile: await attempt(() => framed('/home/secret.html')),
    };
    document.documentElement.dataset.result = JSON.stringify(result);
  })();
</script>
`;

const MARK = `document.documentElement.setAttribute('data-ran', self.origin);
try { localStorage.length; document.documentElement.setAttribute('data-storage', 'open'); }
catch (error) { document.documentElement.setAttribute('data-storage', error.name); }`;

const FILES = {
  'home/open': OPEN,
  'home/secret.txt': 'the secret of SLICC',
  'home/secret.html': '<!doctype html><title>secret page</title>',
  'home/attack.html': ATTACK,
  'home/other.html': '<title>other</title>',
  'home/evil.svg': `<svg xmlns="http://www.w3.org/2000/svg"><script><![CDATA[${MARK}]]></script></svg>`,
  'home/evil.xml': `<?xml version="1.0"?><root><script xmlns="http://www.w3.org/1999/xhtml"><![CDATA[${MARK}]]></script></root>`,
  'home/page.txt': `<!doctype html><script>${MARK}</script>`,
  'home/page.png': `<!doctype html><script>${MARK}</script>`,
  'home/page.mp4': `<!doctype html><script>${MARK}</script>`,
};

async function seven(t) {
  const page = await chrome.page(t);
  await page.init(finder);
  await boot(page);
  await put(page, FILES);
  return page;
}

async function open(page, name) {
  await run(page, `bash /home/open ${name}; echo "${name} $?"`);
  await allowed(page, `${name} 0`);
  return shownTab(chrome, name);
}

test('a shown HTML file runs in an origin of its own and reaches nothing of SLICC’s', async (t) => {
  const page = await seven(t);
  await page.evaluate(() => {
    localStorage.setItem('probe.secret', 'the secret of SLICC');
    return cookieStore.set('probe', 'secret');
  });
  const workers = () =>
    page.evaluate(async () =>
      (await navigator.serviceWorker.getRegistrations()).map(({ active, scope }) => [
        scope,
        active?.scriptURL,
      ])
    );
  const heard = await page.evaluate(async () => {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    for (const track of stream.getTracks()) track.stop();
    return stream.getAudioTracks().length;
  });
  assert.equal(heard, 1, 'SLICC’s own page may use the microphone here');
  const before = await workers();
  const found = await open(page, 'attack.html');
  assert.equal(found.canAccessOpener, false);
  const tab = await attached(t, chrome, found);
  const result = JSON.parse(await tab.until(() => document.documentElement.dataset.result));
  t.diagnostic(JSON.stringify(result));
  const { origin, opener, isolated, framedPage, framedFile, ...rest } = result;
  assert.deepEqual(
    { origin, opener, isolated },
    {
      origin: 'got null',
      opener: 'got null',
      isolated: 'got false',
    }
  );
  assert.equal(framedPage, 'got nothing to read');
  assert.equal(framedFile, 'got nothing to read');
  for (const [what, answer] of Object.entries(rest)) assert.match(answer, /^denied /, what);
  assert.match(rest.microphone, /^denied (NotAllowed|Security)Error$/);
  assert.deepEqual(await workers(), before);
  const cookies = await page.evaluate(async () =>
    (await cookieStore.getAll()).map(({ name }) => name)
  );
  assert.ok(cookies.includes('probe') && !cookies.includes('planted'), cookies.join(', '));
  assert.deepEqual(page.errors, []);
});

test('SVG and XML scripts run in an origin of their own, and a page that claims to be text, a picture or a video runs none', async (t) => {
  const page = await seven(t);
  for (const name of ['evil.svg', 'evil.xml']) {
    const tab = await attached(t, chrome, await open(page, name));
    const ran = await tab.until(() => {
      const { attributes } = document.documentElement;
      const storage = attributes['data-storage']?.value;
      return storage && { origin: attributes['data-ran'].value, storage };
    });
    assert.deepEqual(ran, { origin: 'null', storage: 'SecurityError' }, name);
  }
  for (const [name, type] of [
    ['page.txt', 'text/plain'],
    ['page.png', 'image/png'],
    ['page.mp4', 'video/mp4'],
  ]) {
    const tab = await attached(t, chrome, await open(page, name));
    const seen = await tab.until(
      () =>
        document.readyState === 'complete' && {
          type: document.contentType,
          ran: document.documentElement.hasAttribute('data-ran'),
          scripts: document.scripts.length,
        }
    );
    assert.deepEqual(seen, { type, ran: false, scripts: 0 }, name);
  }
  assert.deepEqual(page.errors, []);
});

test('a shown file’s address works for a reload, leads to no other file, and ends with the SLICC tab it came from', async (t) => {
  const page = await seven(t);
  const found = await open(page, 'attack.html');
  const tab = await attached(t, chrome, found);
  await tab.until(() => document.documentElement.dataset.result);
  await tab.reload();
  await tab.until(() => document.documentElement.dataset.result);
  assert.equal(await tab.evaluate(() => location.href), found.url);
  await tab.evaluate(() => document.getElementById('next').click());
  await tab.until(() => location.pathname.endsWith('/other.html'));
  await says(tab, GONE);
  await tab.goto(found.url);
  await tab.until(() => document.documentElement.dataset.result);

  const other = await page.tab();
  await other.goto(found.url);
  await other.until(() => document.documentElement.dataset.result);
  chrome.overrides.set('/left.html', '<!doctype html><title>left SLICC</title>');
  await page.goto('/left.html');
  await other.goto(found.url);
  await says(other, GONE);
});
