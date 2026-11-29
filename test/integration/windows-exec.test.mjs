import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { boot } from './bios.mjs';
import { debug, NEEDS_TARBALL, patchedKernel, seed, sh } from './boxes.mjs';
import { launch } from './chrome.mjs';
import { windowsAssets } from './windows-assets.mjs';

const assets = await windowsAssets();
const chrome = await launch({ timeout: 600000, roots: [...assets.roots, ['/', 'src/']] });
after(() => chrome.close());

const HOME = '/home/demo';
const URL_ONE = 'http://registry.npmjs.org/unkernel';
const jsonName = 'jq -r .name';

const boxInfo = (page) => page.evaluate(() => globalThis.sliccWindows.box.info);

async function bootSeven(t) {
  const page = await chrome.page(t);
  await page.init(debug);
  await patchedKernel(chrome);
  await boot(page);
  const seeded = await seed(page, [
    ...assets.images.map((image) => [image.url, image.path]),
    ['/opt/windows/curl.exe', `${HOME}/curl.exe`],
    ...(assets.curl64 ? [['/opt/windows/curl64.exe', `${HOME}/curl64.exe`]] : []),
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

  if (assets.curl64) {
    const x64 = await sh(page, './curl64.exe --version; echo "status=$?"', HOME);
    assert.equal(x64.stdout, 'status=126\n');
    assert.match(x64.stderr, /x86_64 Windows program; the Windows box runs 32-bit/);
  }
  t.diagnostic(JSON.stringify(await page.evaluate(() => globalThis.sliccWindows.runs.slice(-3))));
});
