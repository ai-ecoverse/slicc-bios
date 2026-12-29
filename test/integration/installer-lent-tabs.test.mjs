import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { after, test } from 'node:test';
import { boot, ready } from './bios.mjs';
import { launch } from './chrome.mjs';
import {
  deploy,
  expected,
  FIXTURE,
  hookWorker,
  listen,
  NEW_LOCK,
  OLD_LOCK,
  release,
  snapshot,
  unhookWorker,
  V1,
  V2,
} from './interrupt-fixture.mjs';

const chrome = await launch({ tools: false, timeout: 120000 });
after(() => chrome.close());

const INERT = '/installer-lent.html';
const CHANNEL = 'installer-lent';
const NOTES = 'home/installer-lent/notes.txt';
const TIMEOUT = { timeout: 10 * 60 * 1000 };
const FIRST = await release(chrome, '1.0.0', V1);
const NEXT = await release(chrome, '2.0.0', V2);
const source = (path) => readFile(new URL(`../../src/${path}`, import.meta.url), 'utf8');

function streams(channel) {
  const say = new BroadcastChannel(channel);
  const { createWritable } = FileSystemFileHandle.prototype;
  FileSystemFileHandle.prototype.createWritable = async function (...args) {
    const root = await navigator.storage.getDirectory();
    say.postMessage(`streamed ${(await root.resolve(this))?.join('/')}`);
    return createWritable.apply(this, args);
  };
}

async function parts() {
  let dir = await navigator.storage.getDirectory();
  for (const part of ['var', 'lib', 'slicc', 'parts']) dir = await dir.getDirectoryHandle(part);
  return Array.fromAsync(dir.keys());
}

const heard = (page) => page.evaluate(() => window.heard.splice(0));

const updated = expected({ files: V2, from: NEXT, lock: NEW_LOCK, user: null });

async function begin(t) {
  const page = await chrome.page(t);
  t.after(() => unhookWorker(chrome));
  chrome.overrides.set(INERT, '<!doctype html><title>installer-lent</title>');
  deploy(chrome, FIRST, OLD_LOCK);
  const holder = await page.tab();
  await holder.goto(INERT);
  await holder.evaluate(listen, CHANNEL);
  await page.send('Page.bringToFront');
  return { page, holder };
}

test(
  'a first install, an update and a repair in Chrome write every file without createWritable, and a start that changes nothing writes none',
  TIMEOUT,
  async (t) => {
    const { page, holder } = await begin(t);
    const counted = `(${streams})('${CHANNEL}');\n`;
    chrome.overrides.set('/installer.js', `${counted}${await source('installer.js')}`);
    chrome.overrides.set('/bios.js', `${counted}${await source('bios.js')}`);
    await hookWorker(chrome, { channel: CHANNEL, dir: '' });
    t.after(() => {
      for (const path of ['/installer.js', '/bios.js', '/seed/site.js'])
        chrome.overrides.delete(path);
    });

    await boot(page, undefined, { tools: false });
    const first = await heard(holder);
    t.diagnostic(`the first install wrote ${first.length} files`);
    assert.deepEqual(
      first.filter((line) => line.startsWith('streamed')),
      []
    );
    for (const path of [`${FIXTURE}/b.js`, 'node_modules/pako/package.json', 'os/os.js'])
      assert.ok(first.includes(`stored ${path}`), `the first install stored ${path}`);

    await boot(page, undefined, { tools: false });
    assert.deepEqual(await heard(holder), []);

    deploy(chrome, NEXT, NEW_LOCK);
    chrome.overrides.set('/seed/site.js', `${await source('seed/site.js')}\n`);
    await page.evaluate(async (path) => {
      let dir = await navigator.storage.getDirectory();
      for (const part of path.split('/')) dir = await dir.getDirectoryHandle(part);
      await dir.removeEntry('README.md');
    }, 'node_modules/pako');
    await boot(page, undefined, { tools: false });
    const next = await heard(holder);
    assert.deepEqual(
      [...new Set(next)].filter((line) => !line.startsWith('stored node_modules/pako/')).sort(),
      [
        `${FIXTURE}/a.js`,
        `${FIXTURE}/b.js`,
        `${FIXTURE}/package.json`,
        'opt/slicc/base/pnpm-lock.yaml',
        'os/site.js',
        `var/lib/bios/${FIXTURE}.json`,
        'var/lib/bios/node_modules/pako.json',
        'var/lib/slicc/pnpm-lock.yaml',
      ]
        .map((path) => `stored ${path}`)
        .sort()
    );
    assert.ok(next.includes('stored node_modules/pako/README.md'), next.join(', '));
    assert.deepEqual(await page.evaluate(parts), []);
  }
);

for (const [who, second] of [
  ['its only tab closes', false],
  ['one of two tabs closes', true],
])
  test(
    `when SLICC is updating and ${who} in the middle of a file, no half-written file is left in place and ${second ? 'the other tab finishes the update' : 'the next start does the update again'}`,
    TIMEOUT,
    async (t) => {
      const { page, holder } = await begin(t);
      await boot(page, undefined, { tools: false });
      await page.goto(INERT);
      await hookWorker(chrome, {
        channel: CHANNEL,
        dir: `${FIXTURE}/`,
        content: V2['b.js'],
        how: 'stuck',
      });
      deploy(chrome, NEXT, NEW_LOCK);
      await page.goto('/');
      await holder.within(
        5 * 60 * 1000,
        (half) => window.heard.includes(half),
        `half of ${V2['b.js']}`
      );
      unhookWorker(chrome);
      const cut = await holder.evaluate(snapshot, FIXTURE, NOTES);
      const { 'a.js': either, ...others } = cut.files;
      assert.deepEqual(others, {
        'package.json': V1['package.json'],
        'b.js': 'b1',
        'old.js': 'old',
      });
      assert.ok([V1['a.js'], V2['a.js']].includes(either), either);
      const whole = expected({ files: V1, from: FIRST, lock: OLD_LOCK });
      for (const kept of ['ledger', 'receipt', 'lock', 'base'])
        assert.deepEqual(cut[kept], whole[kept], `the ${kept} of the installed version`);
      assert.ok((await holder.evaluate(parts)).length, 'the half-written copy');

      const other = await page.tab();
      if (second) {
        await other.goto('/');
        await other.within(60000, () =>
          /^waiting \d+ s for another install of the packages/.test(
            document.querySelector('[data-step="packages"] output')?.value ?? ''
          )
        );
      }
      await page.close();
      if (!second) await other.goto('/');
      await other.send('Page.bringToFront');
      await ready(other, undefined, { tools: false });
      assert.deepEqual(await other.evaluate(snapshot, FIXTURE, NOTES), updated);
      assert.deepEqual(await other.evaluate(parts), []);
    }
  );
