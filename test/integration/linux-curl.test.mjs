import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { boot } from './bios.mjs';
import { debug, NEEDS_TARBALL, patchedKernel, seed, sh } from './boxes.mjs';
import { launch } from './chrome.mjs';
import { cacheRoot, linuxAssets } from './linux-assets.mjs';

const assets = await linuxAssets();
const chrome = await launch({
  timeout: 300000,
  roots: [...assets.roots, ['/opt/linux/', `${cacheRoot}linux/`], ['/', 'src/']],
});
after(() => chrome.close());

test('an unmodified static curl from seven’s bash reaches the network through seven’s proxy', {
  skip: NEEDS_TARBALL,
}, async (t) => {
  const page = await chrome.page(t);
  await page.init(debug);
  await patchedKernel(chrome);
  await boot(page);
  const seeded = await seed(page, [
    [assets.distro, assets.distro],
    ['/opt/linux/curl-linux', '/home/demo/curl-linux'],
  ]);
  t.diagnostic(`seeded ${JSON.stringify(seeded)}`);
  assert.equal(seeded[1].size, assets.curl.bytes);
  const chmod = await sh(page, 'chmod +x /home/demo/curl-linux');
  assert.equal(chmod.status, 0, chmod.stderr);

  const version = await sh(page, './curl-linux --version', '/home/demo');
  t.diagnostic(`cold --version: ${version.ms} ms; ${version.stdout.split('\n')[0]}`);
  assert.equal(version.status, 0, version.stderr);
  assert.match(version.stdout, /^curl 8\.23\.0 \(aarch64-/);
  const info = await page.evaluate(() => globalThis.sliccLinux.box.info);
  t.diagnostic(`box: ${JSON.stringify(info)}`);
  assert.equal(info.net, 'proxy');

  const name = await sh(
    page,
    './curl-linux -s http://registry.npmjs.org/unkernel | jq -r .name',
    '/home/demo'
  );
  t.diagnostic(`curl | jq: ${name.ms} ms`);
  assert.equal(name.stderr, '');
  assert.equal(name.stdout, 'unkernel\n');
  assert.equal(name.status, 0);

  const warm = [];
  for (let i = 0; i < 3; i++)
    warm.push(
      (
        await sh(
          page,
          './curl-linux -s -o /dev/null http://registry.npmjs.org/unkernel',
          '/home/demo'
        )
      ).ms
    );
  t.diagnostic(`warm curl: ${warm.join(', ')} ms`);

  const status = await sh(
    page,
    "./curl-linux -s -o /dev/null -w '%{http_code}' http://registry.npmjs.org/unkernel",
    '/home/demo'
  );
  assert.equal(status.stdout, '200');
});
