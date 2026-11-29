import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { boot } from './bios.mjs';
import { debug, NEEDS_TARBALL, patchedKernel, seed, sh } from './boxes.mjs';
import { launch } from './chrome.mjs';
import { darwinAssets } from './darwin-assets.mjs';

const assets = await darwinAssets();
const chrome = await launch({
  tools: false,
  timeout: 600000,
  roots: [...assets.roots, ['/', 'src/']],
});
after(() => chrome.close());

const DEMO = '/home/demo';
const WRITE_OUT = "'%{http_code} %{size_download}\\n'";

async function bootSeven(t) {
  const page = await chrome.page(t);
  await page.init(debug);
  await patchedKernel(chrome);
  await boot(page);
  const placed = await seed(page, [['/opt/darwin/curl-macos', `${DEMO}/curl-macos`]]);
  assert.equal(placed[0].size, assets.bytes);
  const chmod = await sh(page, `chmod 755 ${DEMO}/curl-macos`);
  assert.equal(chmod.status, 0, chmod.stderr);
  return page;
}

const info = (page) =>
  page.evaluate(() => ({
    box: globalThis.sliccDarwin.box.info,
    runs: globalThis.sliccDarwin.runs,
  }));

test('runs Darwin commands from seven through the darwin launcher', async (t) => {
  const page = await bootSeven(t);
  const cold = await sh(page, 'darwin uname -sm', DEMO);
  t.diagnostic(`cold: ${cold.ms} ms ${JSON.stringify((await info(page)).box)}`);
  assert.equal(cold.stderr, '');
  assert.equal(cold.stdout, 'Darwin arm64\n');
  assert.equal(cold.status, 0);
  const piped = await sh(
    page,
    'printf "b\\na\\n" | darwin sort; darwin sh -c "exit 3"; echo rc=$?',
    DEMO
  );
  assert.equal(piped.stdout, 'a\nb\nrc=3\n', piped.stderr);
  const pwd = await sh(page, 'darwin pwd', DEMO);
  assert.equal(pwd.stdout, `${DEMO}\n`);
});

test('runs an unmodified arm64 macOS curl from seven’s bash, stdin piped, over seven’s network', {
  skip: NEEDS_TARBALL,
}, async (t) => {
  const page = await bootSeven(t);
  const version = await sh(page, './curl-macos --version | head -1', DEMO);
  t.diagnostic(`cold --version: ${version.ms} ms ${JSON.stringify((await info(page)).box)}`);
  assert.match(version.stdout, /^curl 8\.23\.0 \(aarch64-apple-darwin\)/, version.stderr);

  const proof = `./curl-macos -s -K - -o /dev/null -w ${WRITE_OUT} <<< 'url = "http://registry.npmjs.org/unkernel"'`;
  const times = [];
  for (let i = 0; i < 3; i++) {
    const got = await sh(page, proof, DEMO);
    times.push(got.ms);
    assert.equal(got.status, 0, got.stderr);
    assert.match(got.stdout, /^200 \d+\n$/, got.stderr);
  }
  t.diagnostic(`registry document: ${times.join(', ')} ms`);

  const tarball = await sh(
    page,
    `printf 'url = "http://registry.npmjs.org/unkernel/-/unkernel-0.2.0-261127-3b71fa5.tgz"\\n' | ./curl-macos -s -K - -o /dev/null -w '%{http_code} %{size_download} bytes\\n'`,
    DEMO
  );
  t.diagnostic(`tarball: ${tarball.ms} ms ${tarball.stdout.trim()}`);
  assert.match(tarball.stdout, /^200 \d{7,} bytes\n$/, tarball.stderr);

  const runs = (await info(page)).runs.map((run) => `${run.waitMs}/${run.spawnMs}`);
  t.diagnostic(`facade wait/spawn ms: ${runs.join(' ')}`);
  t.diagnostic(`connects: ${(await info(page)).box.connects.join(' ')}`);

  await page.within(120000, () => globalThis.sliccDarwin.box.info.warm?.state !== 'none');
  const saved = (await info(page)).box.warm;
  t.diagnostic(`warm snapshot: ${JSON.stringify(saved)}`);
  assert.equal(saved.state, 'saved');
  await boot(page);
  const restored = await sh(page, proof, DEMO);
  const after = (await info(page)).box;
  t.diagnostic(
    `after reload: ${restored.ms} ms, boot ${after.bootMs} ms, agent ${after.agentMs} ms, ${JSON.stringify(after.warm)}`
  );
  assert.equal(after.warm.state, 'restored');
  assert.match(restored.stdout, /^200 \d+\n$/, restored.stderr);
  const again = await sh(page, proof, DEMO);
  t.diagnostic(`after reload, warm: ${again.ms} ms`);
});
