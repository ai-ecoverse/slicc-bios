import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { boot, opfs, run, screen } from './bios.mjs';
import { launch } from './chrome.mjs';
import { kidoAssets } from './kido-assets.mjs';

const assets = await kidoAssets();
const chrome = await launch({
  tools: false,
  roots: [
    ['/opt/kido/', assets.root],
    ['/', 'src/'],
  ],
});
after(() => chrome.close());

async function bootKido(page, query, ms = 240000) {
  await page.goto(`/os/kido.html${query}`);
  await page.within(ms, () => Boolean(globalThis.sliccKido?.model || globalThis.sliccKido?.error));
  const failed = await page.evaluate(() => globalThis.sliccKido.error ?? null);
  assert.equal(failed, null, failed ?? '');
  return page.evaluate(() => globalThis.sliccKido.info);
}

async function exec(page, command, timeout = 120000) {
  const id = await page.evaluate(
    (command, timeout) => {
      const kido = globalThis.sliccKido;
      kido.runs ??= [];
      const run = { done: false };
      kido.runs.push(run);
      kido.exec(command, { timeout }).then(
        (result) => Object.assign(run, { done: true, result }),
        (error) => Object.assign(run, { done: true, error: String(error?.message ?? error) })
      );
      return kido.runs.length - 1;
    },
    command,
    timeout
  );
  await page.within(timeout + 5000, (id) => globalThis.sliccKido.runs[id].done, id);
  const run = await page.evaluate((id) => globalThis.sliccKido.runs[id], id);
  if (run.error) throw new Error(run.error);
  return run.result;
}

test('restores kido’s warm Darwin snapshot under the SLICC UI', async (t) => {
  const page = await chrome.page(t);
  await boot(page);
  const files = await opfs(page);
  assert.ok(files.includes('os/kido-worker.js'));

  const info = await bootKido(page, '?net=off');
  t.diagnostic(
    `restored ${info.bytes} bytes in ${Math.round(info.restoreMs)} ms, up in ${Math.round(info.totalMs)} ms`
  );
  assert.equal(info.mode, 'instant');

  const uname = await exec(page, 'uname -a');
  t.diagnostic(uname.stdout.trim());
  assert.equal(uname.exitCode, 0);
  assert.match(uname.stdout, /^Darwin .*arm64/m);
  const versions = await exec(page, 'sw_vers');
  t.diagnostic(versions.stdout.trim());
  assert.match(versions.stdout, /KidoDarwin/);
  const failed = await exec(page, 'false');
  assert.equal(failed.exitCode, 1);

  await page.until(() =>
    document
      .querySelector('slicc-app')
      ?.dock?.api.panels.some((panel) => panel.id.startsWith('terminal:'))
  );
  await run(page, 'echo "kido says $(uname -m)"');
  await page.within(60000, async () => {
    const { dock } = document.querySelector('slicc-app');
    const id = dock.api.panels
      .map((panel) => panel.id)
      .findLast((id) => id.startsWith('terminal:'));
    return dock.content(id).screen.textContent.includes('kido says arm64');
  });
  t.diagnostic((await screen(page)).trim().slice(-400));
});

test('measures process starts and compute on kido', async (t) => {
  const page = await chrome.page(t);
  await boot(page);
  await bootKido(page, '?net=off');
  const cases = [
    ['300 process starts', 'i=0; while [ $i -lt 300 ]; do /bin/true || exit 9; i=$((i+1)); done'],
    ['seq 100000 | sort -r', 'seq 100000 | sort -r | tail -1'],
    ['seq 250000 | gzip | gunzip', 'seq 250000 | gzip | gunzip | wc -l'],
    ['5000 shell loop iterations', 'i=0; while [ $i -lt 5000 ]; do i=$((i+1)); done; echo $i'],
  ];
  for (const [name, command] of cases) {
    const result = await exec(page, command, 600000);
    t.diagnostic(`${name}: ${Math.round(result.ms)} ms (${result.stdout.trim()})`);
    assert.equal(result.exitCode, 0, `${name}: ${result.stdout}`);
  }
  const stats = await page.evaluate(() => globalThis.sliccKido.stats());
  t.diagnostic(`${Math.round(stats.mips)} MIPS, ${stats.fetchedChunks} disk chunks fetched`);
});

test('cold boots unmodified XNU from instruction 0 to a shell', async (t) => {
  const page = await chrome.page(t);
  await boot(page);
  const info = await bootKido(page, '?boot=cold&net=off', 1800000);
  t.diagnostic(`cold boot to "# " in ${Math.round(info.promptMs)} ms`);
  assert.equal(info.mode, 'cold');
  const uname = await exec(page, 'uname -m');
  assert.equal(uname.stdout.trim(), 'arm64');
});

test('answers the guest’s plain HTTP through the page’s fetch()', async (t) => {
  const page = await chrome.page(t);
  await boot(page);
  await bootKido(page, '');
  const curl = await exec(
    page,
    "curl -sS -o /tmp/p.json -w '%{http_code} %{size_download} dns=%{time_namelookup} connect=%{time_connect} first=%{time_starttransfer} total=%{time_total}\\n' http://cdn.jsdelivr.net/npm/unkernel@0.2.0-261127-3b71fa5/package.json && head -c 120 /tmp/p.json",
    180000
  );
  t.diagnostic(JSON.stringify(curl));
  assert.equal(curl.exitCode, 0, curl.stdout);
  assert.match(curl.stdout, /^200 /);
  assert.match(curl.stdout, /"name": ?"unkernel"/);
  const tls = await exec(
    page,
    'curl -sS -m 20 https://registry.npmjs.org/ >/dev/null; echo rc=$?',
    60000
  );
  t.diagnostic(JSON.stringify(tls));
  assert.doesNotMatch(tls.stdout, /rc=0/);
  const blocked = await exec(
    page,
    'curl -sS -m 20 http://example.com/ >/dev/null; echo rc=$?',
    60000
  );
  t.diagnostic(JSON.stringify(blocked));
  assert.doesNotMatch(blocked.stdout, /rc=0/);
  const connects = await page.evaluate(() => globalThis.sliccKido.connects);
  t.diagnostic(`connects: ${connects.join(' ')}`);
  assert.ok(connects.includes('cdn.jsdelivr.net:80'));
});
