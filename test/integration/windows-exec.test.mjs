import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { boot } from './bios.mjs';
import { debug, NEEDS_TARBALL, patchedKernel, seed, sh } from './boxes.mjs';
import { launch } from './chrome.mjs';
import { windowsAssets } from './windows-assets.mjs';

const assets = await windowsAssets();
const chrome = await launch({
  timeout: 900000,
  roots: [...assets.roots, ...assets.win64.roots.slice(1), ['/', 'src/']],
});
after(() => chrome.close());

const HOME = '/home/demo';
const URL_ONE = 'http://registry.npmjs.org/unkernel';
const jsonName = 'jq -r .name';

const boxInfo = (page) => page.evaluate(() => globalThis.sliccWindows.box.info);

async function bootSeven(t, { win64 = false } = {}) {
  const page = await chrome.page(t);
  await page.init(debug);
  await patchedKernel(chrome);
  await boot(page);
  const seeded = await seed(page, [
    ...(win64 ? assets.win64.images : assets.images).map((image) => [image.url, image.path]),
    ['/opt/windows/curl.exe', `${HOME}/curl.exe`],
    ['/opt/windows/curl64.exe', `${HOME}/curl64.exe`],
  ]);
  t.diagnostic(`seeded ${seeded.map((file) => `${file.path} ${file.size} B`).join(', ')}`);
  const chmod = await sh(page, `chmod 755 ${HOME}/curl*.exe`, HOME);
  assert.equal(chmod.status, 0, chmod.stderr);
  return page;
}

test('runs the official win32 curl.exe from bash in the Windows box', {
  skip: NEEDS_TARBALL,
}, async (t) => {
  const page = await bootSeven(t);

  const began = Date.now();
  await page.evaluate(() => {
    void globalThis.sliccWindows.box.start().catch(() => {});
  });
  await page.within(300000, () =>
    ['ready', 'failed'].includes(globalThis.sliccWindows.box.info.state)
  );
  t.diagnostic(`box boot: ${Date.now() - began} ms ${JSON.stringify(await boxInfo(page))}`);
  assert.equal((await boxInfo(page)).state, 'ready');
  const cold = await sh(page, './curl.exe --version', HOME);
  t.diagnostic(`cold: ${cold.ms} ms ${JSON.stringify(await boxInfo(page))}`);
  assert.equal(cold.status, 0, cold.stderr);
  assert.match(cold.stdout, /^curl 8\.15\.0 \(i686-w64-mingw32\)/);

  const warm = [];
  for (let i = 0; i < 3; i++) warm.push((await sh(page, './curl.exe --version', HOME)).ms);
  t.diagnostic(`warm --version: ${warm.join(', ')} ms`);

  const get = await sh(page, `./curl.exe -s ${URL_ONE} | ${jsonName}`, HOME);
  t.diagnostic(`GET ${URL_ONE}: ${get.ms} ms`);
  assert.equal(get.stdout, 'unkernel\n', get.stderr);

  const config = await sh(
    page,
    `printf 'url = "${URL_ONE}/latest"\\n' | ./curl.exe -s -K - | jq -r .name`,
    HOME
  );
  t.diagnostic(`-K - from stdin: ${config.ms} ms`);
  assert.equal(config.stdout, 'unkernel\n', config.stderr);

  const warmGets = [];
  for (let i = 0; i < 3; i++)
    warmGets.push((await sh(page, `./curl.exe -s -o /dev/null ${URL_ONE}/latest`, HOME)).ms);
  t.diagnostic(`warm GET: ${warmGets.join(', ')} ms`);

  const status = await sh(page, './curl.exe --no-such-option 2>/dev/null; echo "status=$?"', HOME);
  assert.equal(status.stdout, 'status=2\n');

  const stderr = await sh(page, './curl.exe --no-such-option 2>&1 >/dev/null | head -1', HOME);
  assert.match(stderr.stdout, /option --no-such-option: is unknown/);

  const written = await sh(
    page,
    `./curl.exe -s -o latest.json ${URL_ONE}/latest && jq -r .name latest.json`,
    HOME
  );
  assert.equal(written.stdout, 'unkernel\n', written.stderr);

  const local = await sh(
    page,
    'printf "hello from seven\\n" > note.txt && ./curl.exe -s file:///home/demo/note.txt',
    HOME
  );
  assert.equal(local.stdout, 'hello from seven\n', local.stderr);

  const arm = await sh(
    page,
    'printf "MZ" > arm.exe && chmod +x arm.exe && ./arm.exe; echo "status=$?"',
    HOME
  );
  assert.equal(arm.stdout, 'status=126\n');
  assert.match(arm.stderr, /not a Windows program|DOS program/);
  t.diagnostic(JSON.stringify(await page.evaluate(() => globalThis.sliccWindows.runs.slice(-3))));
});

test('runs the official win64 curl.exe through box64 and Wine in a Debian unkernel box', {
  skip: NEEDS_TARBALL,
}, async (t) => {
  const page = await bootSeven(t, { win64: true });
  const win64 = () => page.evaluate(() => globalThis.sliccWindows.box.win64.info);
  const began = Date.now();
  await page.evaluate(() => {
    void globalThis.sliccWindows.box.win64.ready({ uid: 0 }).catch(() => {});
  });
  await page.within(1200000, () => {
    const info = globalThis.sliccWindows.box.win64.info;
    return info.state === 'failed' || info.prefixMs.root !== undefined;
  });
  t.diagnostic(`win64 box: ${Date.now() - began} ms ${JSON.stringify(await win64())}`);
  assert.equal((await win64()).state, 'ready');

  const version = await sh(page, './curl64.exe --version', HOME);
  t.diagnostic(`first --version: ${version.ms} ms`);
  assert.equal(version.status, 0, version.stderr);
  assert.match(version.stdout, /^curl 8\.23\.0 \(x86_64-w64-mingw32\)/);

  const warm = [];
  for (let i = 0; i < 3; i++) warm.push((await sh(page, './curl64.exe --version', HOME)).ms);
  t.diagnostic(`warm --version: ${warm.join(', ')} ms`);

  const config = await sh(
    page,
    `printf 'url = "${URL_ONE}/latest"\\n' | ./curl64.exe -s -K - | jq -r .name`,
    HOME
  );
  t.diagnostic(`-K - from stdin: ${config.ms} ms`);
  assert.equal(config.stdout, 'unkernel\n', config.stderr);

  const status = await sh(
    page,
    './curl64.exe --no-such-option 2>/dev/null; echo "status=$?"',
    HOME
  );
  assert.equal(status.stdout, 'status=2\n');
  t.diagnostic(JSON.stringify(await page.evaluate(() => globalThis.sliccWindows.runs.slice(-3))));
});
