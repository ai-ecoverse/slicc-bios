import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { serve } from '@ai-ecoverse/slicc-shared-web/harness';
import { FONT_FACES, options } from './chrome.mjs';

const table = (font, tag) => {
  for (let at = 12; at < 12 + font.readUInt16BE(4) * 16; at += 16)
    if (font.toString('latin1', at, at + 4) === tag) return font.readUInt32BE(at + 8);
  return -1;
};

test('the test server answers the Adobe Clean faces seven asks /fonts/ for with a generated TrueType font of that weight, as production answers them, and still refuses any other', async (t) => {
  const server = await serve(options);
  t.after(() => server.close());
  const get = (path) => fetch(new URL(path, server.url), { signal: AbortSignal.timeout(10000) });
  const asked = readFileSync(new URL('../../src/seed/join.css', import.meta.url), 'utf8').match(
    /\/fonts\/AdobeClean-\w+\.otf/g
  );
  assert.deepEqual(asked, ['/fonts/AdobeClean-Regular.otf', '/fonts/AdobeClean-Bold.otf']);
  const spectrum = readFileSync(
    new URL('../../node_modules/@ai-ecoverse/slicc-spectrum/README.md', import.meta.url),
    'utf8'
  );
  assert.match(spectrum, /AdobeClean-\{Regular,Medium,Bold,ExtraBold\}\.otf/);
  assert.deepEqual(
    FONT_FACES.map(([style]) => style),
    ['Regular', 'Medium', 'Bold', 'ExtraBold']
  );
  for (const [style, weight] of FONT_FACES) {
    const response = await get(`fonts/AdobeClean-${style}.otf`);
    assert.equal(response.status, 200, style);
    const font = Buffer.from(await response.arrayBuffer());
    assert.equal(font.readUInt32BE(0), 0x00010000, `${style} is a TrueType sfnt`);
    for (const tag of [
      'OS/2',
      'cmap',
      'glyf',
      'head',
      'hhea',
      'hmtx',
      'loca',
      'maxp',
      'name',
      'post',
    ])
      assert.ok(table(font, tag) > 0, `${style} has ${tag}`);
    assert.equal(font.readUInt16BE(table(font, 'OS/2') + 4), weight, `${style} weighs ${weight}`);
    assert.equal(font.readUInt32BE(table(font, 'head') + 12), 0x5f0f3cf5, `${style} head magic`);
    assert.ok(font.length < 1024, `${style} is ${font.length} bytes`);
  }
  assert.equal((await get('fonts/AdobeClean-Black.otf')).status, 404);
  assert.equal((await get('seed/join.css')).status, 200);
});
