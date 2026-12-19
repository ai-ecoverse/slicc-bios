import assert from 'node:assert/strict';
import { test } from 'node:test';
import { boot, run } from './bios.mjs';
import { browser, chrome, define, elsewhere, opfsFile } from './browser-port-fixture.mjs';
import { countColor, decodePng } from './png.mjs';

const cli = 'playwright-cli --runtime devtools';
const color = [49, 143, 78];

async function shell(page, name, command, ms) {
  const file = `/tmp/${name}`;
  await run(page, `{ ${command}; } > ${file} 2>&1; echo $? > ${file}.exit`);
  const code = await page.within(
    ms,
    async (name) => {
      const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle('tmp');
      return (await (await (await dir.getFileHandle(`${name}.exit`)).getFile()).text()).trim();
    },
    name
  );
  return { code: Number(code), out: (await opfsFile(page, file)).toString().trim() };
}

test('the pinned CLI sees its ordinary tab behind seven and paints it in place or promptly explains how to capture it', async (t) => {
  const page = await chrome.page(t);
  await page.send('Page.addScriptToEvaluateOnNewDocument', { source: define(browser) });
  await boot(page);
  const path = '/background-paint.html';
  chrome.overrides.set(
    path,
    `<!doctype html><title>Paint target</title><body style="background:rgb(${color})">behind seven`
  );
  const target = elsewhere(path);
  const opened = await shell(
    page,
    'paint-open',
    `${cli} open ${target} && ${cli} eval 'document.visibilityState' && ${cli} tab-list`,
    60000
  );
  assert.equal(opened.code, 0, opened.out);
  assert.match(opened.out, /^hidden$/m, opened.out);
  const index = /^(\d+): .*background-paint\.html/m.exec(opened.out)?.[1];
  assert.ok(index, opened.out);
  const shot = `${cli} screenshot --filename=/tmp/paint.png`;
  const start = Date.now();
  const result = await shell(page, 'paint-shot', shot, 18000);
  t.diagnostic(
    `CLI background screenshot: ${Date.now() - start} ms, exit ${result.code}: ${result.out}`
  );
  assert.equal(
    await page.evaluate(() => document.visibilityState),
    'visible',
    'seven is still in front'
  );
  if (result.code !== 0) {
    assert.match(
      result.out,
      /slicc: refused: .*tab-select <index> --foreground and retry/,
      result.out
    );
    await assert.rejects(opfsFile(page, '/tmp/paint.png'), /not found|could not be found/i);
    const retry = await shell(
      page,
      'paint-retry',
      `${cli} tab-select ${index} --foreground && ${shot}`,
      18000
    );
    assert.equal(retry.code, 0, retry.out);
  }
  const image = decodePng(await opfsFile(page, '/tmp/paint.png'));
  assert.ok(
    countColor(image, color) > 2000,
    `the ${image.width}x${image.height} screenshot contains the driven tab`
  );
});
