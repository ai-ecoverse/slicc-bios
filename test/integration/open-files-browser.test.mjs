import assert from 'node:assert/strict';
import { mkdtemp, open as openFile, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { boot, run, screen, shows } from './bios.mjs';
import { launch } from './chrome.mjs';
import { allowed, attached, finder, pages, press, put, shownTab } from './open-files-page.mjs';

const chrome = await launch({ tools: false });
after(() => chrome.close());

const OPEN = await readFile(
  new URL('../../node_modules/@ai-ecoverse/slicc-open/bin/open', import.meta.url)
);
const BIG = 100 * 1024 * 1024;
const RATE = 176400;
const PDF_VIEWER = 'mhjfbmdgcfjbbpaeojofohoefgiehjai';
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64'
);
const PDF = `%PDF-1.4
1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj
2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj
3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 300 200]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>endobj
4 0 obj<</Length 44>>stream
BT /F1 24 Tf 40 100 Td (Shown by SLICC) Tj ET
endstream endobj
5 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>endobj
trailer<</Root 1 0 R>>
%%EOF
`;

function wav(size) {
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(size - 8, 4);
  header.write('WAVEfmt ', 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(2, 22);
  header.writeUInt32LE(RATE / 4, 24);
  header.writeUInt32LE(RATE, 28);
  header.writeUInt16LE(4, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(size - 44, 40);
  return header;
}

const ASK = `ask() { exec 3<>/dev/embedder && { printf '%s\\n' "$1"; echo '<h1>Hello</h1>'; } >&3 && cat <&3; }\n`;
const header = (kind, name) => JSON.stringify({ kind, name, type: 'text/html' });

async function seven(t, files = {}) {
  const page = await chrome.page(t);
  await page.init(finder);
  await boot(page);
  await put(page, { 'home/open': OPEN, 'home/ask': ASK, ...files });
  return page;
}

function player() {
  const media = document.querySelector('video, audio');
  return {
    tab: document.visibilityState,
    duration: media?.duration || null,
    sought: media?.dataset.sought ? Number(media.dataset.sought) : null,
    at: media?.currentTime,
    seeking: media?.seeking,
    readyState: media?.readyState,
    networkState: media?.networkState,
    error: media?.error && `${media.error.code} ${media.error.message}`,
  };
}

async function heard(tab, what) {
  const has = (what) => {
    const media = document.querySelector('video, audio');
    return !!(media?.error || (what === 'sought' ? media?.dataset.sought : media?.duration));
  };
  const late = await tab.until(has, what).then(
    () => null,
    (error) => error
  );
  const seen = await tab.evaluate(player);
  if (late || seen.error)
    throw new Error(`the player has no ${what}, it reported ${JSON.stringify(seen)}`, {
      cause: late,
    });
  return seen;
}

async function downloads(t, page) {
  const dir = await mkdtemp(join(tmpdir(), 'bios-downloads-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const href = await page.evaluate(() => location.href);
  const { browserContextId } = (await pages(chrome.cdp)).find(({ url }) => url === href);
  const begun = [];
  const states = new Map();
  const off = chrome.cdp.on(({ method, params }) => {
    if (method === 'Browser.downloadWillBegin') begun.push(params);
    if (method === 'Browser.downloadProgress') states.set(params.guid, params);
  });
  t.after(off);
  await chrome.cdp.send('Browser.setDownloadBehavior', {
    behavior: 'allowAndName',
    browserContextId,
    downloadPath: dir,
    eventsEnabled: true,
  });
  return {
    begun,
    async done(count, ms = 60000) {
      const deadline = Date.now() + ms;
      for (;;) {
        const last = begun[count - 1];
        const state = last && states.get(last.guid);
        if (state?.state === 'completed') return { ...last, file: join(dir, last.guid) };
        if (Date.now() > deadline)
          throw new Error(
            `download ${count} didn't complete within ${ms} ms; last saw ${JSON.stringify(state ?? begun)}`
          );
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
    },
  };
}

async function measured(page, what) {
  const box = await page.until(() => {
    const root = window.findConfirm()?.shadowRoot;
    const dialog = root?.querySelector('dialog[open]');
    const body = root?.querySelector('#body');
    const { left, right, width } = dialog?.getBoundingClientRect() ?? {};
    return (
      width > 0 && { left, right, fits: body.scrollWidth <= body.clientWidth + 1, all: innerWidth }
    );
  });
  assert.ok(box.left >= 0 && box.right <= box.all && box.fits, `${what}: ${JSON.stringify(box)}`);
}

async function shots(page, name) {
  await page.screenshot(new URL(`${name}-light.png`, page.dir));
  await page.evaluate(() => document.querySelector('slicc-app').toggleColor());
  await page.screenshot(new URL(`${name}-dark.png`, page.dir));
  await page.evaluate(() => document.querySelector('slicc-app').toggleColor());
}

test('a typed command opens and saves a file at once; anything later asks, and only a click on Open or Save goes on', async (t) => {
  const page = await seven(t);
  const saves = await downloads(t, page);
  await run(page, '. ./ask');
  await run(page, `ask '${header('open.file', 'typed.html')}'; echo "typed $?"`);
  await shows(page, 'typed 0');
  const { url } = await shownTab(chrome, 'typed.html');
  assert.equal(await page.evaluate(() => window.findConfirm()), null);
  assert.ok((await screen(page)).replace(/\s/g, '').includes(url), `the reply names ${url}`);
  await page.send('Page.bringToFront');
  await run(page, `ask '${header('open.download', 'typed-save.html')}'; echo "kept $?"`);
  await shows(page, 'kept 0');
  assert.equal(await page.evaluate(() => window.findConfirm()), null);
  const typed = await saves.done(1);
  assert.equal(typed.suggestedFilename, 'typed-save.html');
  assert.equal(await readFile(typed.file, 'utf8'), '<h1>Hello</h1>\n');

  await run(page, `sleep 8; ask '${header('open.file', 'later.html')}'; echo "later $?"`);
  await page.until(() => !!window.findConfirm());
  assert.match(
    await page.evaluate(() => window.findConfirm().shadowRoot.textContent),
    /Open this file\?[\s\S]*A program asks SLICC to open “later\.html” in a new tab/
  );
  await shots(page, 'open-file-prompt');
  await press(page, 'cancel');
  await shows(page, 'the request to open the file was dismissed');
  await shows(page, 'later 1');

  const long = `${'long-name-'.repeat(20)}.html`;
  await run(page, `sleep 12; ask '${header('open.download', long)}'; echo "long $?"`);
  await page.until(() => !!window.findConfirm());
  assert.match(
    await page.evaluate(() => window.findConfirm().shadowRoot.textContent),
    /Save this file\?[\s\S]*A program asks SLICC to save “long-name-.*\.html” on this device/
  );
  await shots(page, 'save-file-prompt');
  const metrics = { width: 420, height: 800, deviceScaleFactor: 1, mobile: false };
  await page.send('Emulation.setDeviceMetricsOverride', metrics);
  await page.until(() => document.querySelector('slicc-app').screen === 'phone');
  await measured(page, 'the long name at 420');
  await page.screenshot(new URL('save-file-prompt-420.png', page.dir));
  await page.send('Emulation.clearDeviceMetricsOverride');
  await page.until(() => document.querySelector('slicc-app').screen === 'desktop');
  assert.equal(saves.begun.length, 1);
  await press(page, 'action');
  await shows(page, 'long 0');
  assert.equal((await saves.done(2)).suggestedFilename, long);
  const open = (await pages(chrome.cdp)).filter((info) => info.url.includes('/later.html'));
  assert.deepEqual(open, []);
  assert.deepEqual(page.errors, []);
});

test('open shows a picture, a PDF and a sound', async (t) => {
  const page = await seven(t, {
    'home/dot.png': PNG,
    'home/paper.pdf': PDF,
    'home/tone.wav': Buffer.concat([wav(RATE + 44), Buffer.alloc(RATE)]),
  });
  const show = async (name) => {
    await run(page, `bash open ${name}; echo "${name} $?"`);
    await allowed(page, `${name} 0`);
    const tab = await attached(t, chrome, await shownTab(chrome, name));
    await page.send('Page.bringToFront');
    return tab;
  };
  const picture = await show('dot.png');
  await picture.until(() => document.images[0]?.naturalWidth === 1);

  const sound = await show('tone.wav');
  await sound.send('Page.bringToFront');
  const { duration: seconds } = await heard(sound, 'duration');
  await page.send('Page.bringToFront');
  assert.ok(Math.abs(seconds - 1) < 0.01, `the sound lasts ${seconds} s`);

  const paper = await show('paper.pdf');
  await paper.until(() => document.contentType === 'application/pdf');
  const at = await paper.evaluate(() => location.href);
  const deadline = Date.now() + 30000;
  for (;;) {
    const { targetInfos } = await chrome.cdp.send('Target.getTargets');
    const viewer = targetInfos.find(({ url }) => url.includes(PDF_VIEWER));
    const inside = targetInfos.filter(({ parentId }) => viewer && parentId === viewer.targetId);
    if (inside.some(({ url }) => url === at)) break;
    if (Date.now() > deadline)
      throw new Error(
        `Chrome's PDF viewer never loaded the file; the targets: ${targetInfos.map(({ type, url }) => `${type} ${url}`).join(', ')}`
      );
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  await paper.send('Page.bringToFront');
  await paper.screenshot(new URL('shown-pdf.png', page.dir));
  assert.deepEqual(page.errors, []);
});

test('a file of 100 MB plays with seeking, and downloads whole', {
  timeout: 10 * 60 * 1000,
}, async (t) => {
  const page = await seven(t, { 'home/head.wav': wav(BIG) });
  const saves = await downloads(t, page);
  await run(
    page,
    `{ cat head.wav; head -c ${BIG - 44} /dev/zero; } > big.wav && stat -c 'size %s' big.wav`
  );
  await shows(page, `size ${BIG}`);
  await run(page, 'bash open big.wav; echo "shown $?"');
  await allowed(page, 'shown 0', 5 * 60 * 1000);
  const tab = await attached(t, chrome, await shownTab(chrome, 'big.wav'));
  await tab.send('Page.bringToFront');
  const { duration } = await heard(tab, 'duration');
  assert.equal(Math.round(duration), Math.round((BIG - 44) / RATE));
  await tab.evaluate(() => {
    const media = document.querySelector('video, audio');
    media.addEventListener('seeked', () => (media.dataset.sought = media.currentTime), {
      once: true,
    });
    media.currentTime = 500;
  });
  const { sought } = await heard(tab, 'sought');
  assert.ok(Math.abs(sought - 500) < 0.5, `the player went to ${sought} s instead of 500 s`);
  await page.send('Page.bringToFront');
  await run(page, 'bash open -d big.wav; echo "saved $?"');
  await allowed(page, 'saved 0', 5 * 60 * 1000);
  const { file, suggestedFilename } = await saves.done(1, 2 * 60 * 1000);
  assert.equal(suggestedFilename, 'big.wav');
  assert.equal((await stat(file)).size, BIG);
  const handle = await openFile(file);
  t.after(() => handle.close());
  const { buffer } = await handle.read(Buffer.alloc(44), 0, 44, 0);
  assert.deepEqual(buffer, wav(BIG));
  assert.deepEqual(page.errors, []);
});
