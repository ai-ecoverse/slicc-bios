import assert from 'node:assert/strict';
import { test } from 'node:test';
import { boot, run, screen, shows } from './bios.mjs';
import { chrome } from './shell-fixture.mjs';

test('installs a command with pnpm add -g and runs it in the same shell', async (t) => {
  const page = await chrome.page(t);
  await boot(page);
  await run(page, 'pnpm add -g @ai-ecoverse/wasm-xxd@9.2.1167-1; echo "added $((40+$?))"');
  await shows(page, 'added 4', 300000);
  assert.match(await screen(page), /added 40/, await screen(page));
  await run(page, 'echo hi | xxd');
  await shows(page, '00000000: 6869 0a');
  await run(
    page,
    'pnpm remove -g @ai-ecoverse/wasm-xxd; xxd -v >/dev/null 2>&1; echo "gone $((1000+$?))"'
  );
  await shows(page, 'gone 1', 300000);
  assert.match(await screen(page), /gone 1127/, await screen(page));
  assert.deepEqual(page.errors, []);
});

test('mounts and unmounts a tmpfs with mount and umount', async (t) => {
  const page = await chrome.page(t);
  await boot(page);
  await run(page, 'mount | grep -c "^proc on /proc type proc" | sed "s/^/proc mounted /"');
  await shows(page, 'proc mounted 1');
  await run(
    page,
    'mkdir -p /tmp/m && mount -t tmpfs none /tmp/m && echo "hi $((20 + 22))" > /tmp/m/f && cat /tmp/m/f && mount -t tmpfs | grep -c "^none on /tmp/m type tmpfs" | sed "s/^/listed /" && umount /tmp/m && echo "unmounted $((5 * 5))"'
  );
  await shows(page, 'hi 42');
  await shows(page, 'listed 1');
  await shows(page, 'unmounted 25');
  await run(page, 'ls /tmp/m | wc -l | sed "s/^/left /"');
  await shows(page, 'left 0');
  assert.deepEqual(page.errors, []);
});

test('tar packs and unpacks gzip, xz and bzip2 archives through the base set compressors', async (t) => {
  const page = await chrome.page(t);
  await boot(page);
  await run(
    page,
    'mkdir -p /tmp/pack/src/inner && echo "first file" > /tmp/pack/src/a.txt && seq 500 > /tmp/pack/src/inner/b.txt && ln -s ../a.txt /tmp/pack/src/inner/link && cd /tmp/pack && echo "made $((6 * 7))"'
  );
  await shows(page, 'made 42');
  for (const [flag, suffix] of [
    ['z', 'tgz'],
    ['J', 'txz'],
    ['j', 'tbz'],
  ]) {
    await run(
      page,
      `clear; rm -rf out-${suffix} && mkdir out-${suffix}; tar -c${flag}f src.${suffix} src; echo "pack=$?"; tar -t${flag}vf src.${suffix} | grep inner/link; tar -x${flag}f src.${suffix} -C out-${suffix}; echo "unpack=$?"; ls -lA out-${suffix}/src/inner; diff -r src out-${suffix}/src; echo "diff=$?"; echo "link=$(readlink out-${suffix}/src/inner/link)"; echo "checked ${suffix} $((6 * 7))"`
    );
    await shows(page, `checked ${suffix} 42`);
    const text = await screen(page);
    for (const wanted of ['pack=0', 'unpack=0', 'diff=0', 'link=../a.txt'])
      assert.ok(text.includes(wanted), `${suffix}: no ${wanted} in\n${text}`);
  }
  await run(page, 'clear; tar --zstd -cf src.tzst src 2>/dev/null; echo "zstd exits $?"');
  await shows(page, 'zstd exits 2');
  assert.deepEqual(page.errors, []);
});
