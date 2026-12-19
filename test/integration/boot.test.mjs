import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { after, test } from 'node:test';
import { boot, booted, eventually, installable, opfs, watch } from './bios.mjs';
import { launch, RELEASE } from './chrome.mjs';
import { parseFailures } from './parse-failures.mjs';
import { seedFiles } from './seed.mjs';
import { seedRepairNotes } from './seed-repair-notes.mjs';

const chrome = await launch({ tools: false });
after(() => chrome.close());

const seed = await seedFiles();
const shipped = JSON.parse(
  await readFile(new URL('../../src/packages/package.json', import.meta.url), 'utf8')
);

test('boots through every step into the UI served from OPFS', async (t) => {
  const page = await chrome.page(t);
  const bios = await watch(page);
  const started = performance.now();
  await boot(page);
  const bootMs = Math.round(performance.now() - started);
  const module = '/node_modules/@ai-ecoverse/slicc-browsers/protected.mjs';
  const policy = page.responses.find((reply) => new URL(reply.url).pathname === module);
  assert.equal(policy?.fromServiceWorker, true, 'the booted guard loaded its installed engine');
  const bytes = await readFile(
    new URL(import.meta.resolve('@ai-ecoverse/slicc-browsers/protected.mjs'))
  );
  t.diagnostic(
    `boot: ${bootMs} ms; engine: ${bytes.length} B; seed: ${bios.texts('seed').at(-1)?.split(' ').at(-1)}`
  );

  assert.deepEqual(bios.states(), booted);
  const ui = page.responses.find((response) => new URL(response.url).pathname === '/os/');
  assert.equal(ui.fromServiceWorker, true);
  assert.equal(ui.headers['x-served-from'], 'opfs');
  assert.ok(!chrome.requests.includes('/os/'));
  await eventually(() => assert.deepEqual(bios.reveals(), ['/:true:false', '/os/:true:true']));
  assert.deepEqual(page.errors, []);

  const files = await opfs(page);
  for (const name of Object.keys(shipped.dependencies)) {
    assert.ok(files.includes(`node_modules/${name}/package.json`), name);
    assert.ok(files.includes(`var/lib/bios/node_modules/${name}.json`), name);
  }
  assert.deepEqual(
    files.filter((path) => path.startsWith('os/')),
    seed.map((name) => `os/${name}`).sort()
  );
  assert.equal(await page.evaluate(() => crossOriginIsolated), true);
  assert.equal(ui.headers['cross-origin-opener-policy'], 'same-origin');
  assert.equal(ui.headers['cross-origin-embedder-policy'], 'require-corp');
});

test('a module worker can classify with the same installed guard as the booted page', async (t) => {
  const page = await chrome.page(t);
  await boot(page);
  const report = await page.evaluate(async () => {
    const module = new URL('guard-engine.js', location.href).href;
    const code = `const started = performance.now();
      const { guardOf } = await import(${JSON.stringify(module)});
      const is = guardOf();
      postMessage({ ordinary: is.url('https://ordinary.example/'),
        protected: is.url('https://seven.sliccy.ai/'), ms: performance.now() - started });`;
    const url = URL.createObjectURL(new Blob([code], { type: 'text/javascript' }));
    const worker = new Worker(url, { type: 'module' });
    let timer;
    try {
      return await new Promise((resolve, reject) => {
        worker.onmessage = ({ data }) => resolve(data);
        worker.onerror = (event) =>
          reject(new Error(`worker importing ${module}: ${event.message}`));
        timer = setTimeout(
          () => reject(new Error(`no guard verdict from ${module} in 20 s`)),
          20000
        );
      });
    } finally {
      clearTimeout(timer);
      worker.terminate();
      URL.revokeObjectURL(url);
    }
  });
  assert.deepEqual([report.ordinary, report.protected], [false, true]);
  t.diagnostic(`installed guard: ${report.ms.toFixed(1)} ms from worker import to first verdicts`);
});

test('reports each step and the download as it happens', async (t) => {
  const page = await chrome.page(t);
  const bios = await watch(page);
  await boot(page);

  const [opfs] = bios.texts('opfs');
  assert.match(opfs, /^(persistent|best effort), [\d,.]+[kMG]?B free$/);
  assert.deepEqual(bios.texts('installer'), ['connection #1']);
  const packages = bios.texts('packages');
  assert.equal(packages[0], 'reading the lockfile');
  assert.match(packages[1], /^downloading node_modules\/[@\w./-]+$/);
  assert.match(
    packages.find((text) => /^\d+\//.test(text)),
    new RegExp(`^1/${installable} node_modules/[@\\w./-]+$`)
  );
  assert.match(
    bios.texts('packages').at(-1),
    new RegExp(`^${installable}/${installable} downloaded from npm, [\\d.]+MB$`)
  );
  const [installed] = bios.texts('seed');
  assert.ok(installed.startsWith(`os/{${seed.join(',')}} `), installed);
  const [, amount, unit] = / (\d+(?:\.\d)?)(B|kB|MB|GB)$/.exec(installed) ?? [];
  assert.ok(unit, `the seed step names no size: ${installed}`);
  assert.ok(
    Number(amount) >= 1 && Number(amount) <= 1000,
    `the seed step's ${amount}${unit} isn't in the unit bios.js picks for that size: ${installed}`
  );
  const origin = await page.evaluate(() => new URL('/', location).href);
  assert.deepEqual(bios.texts('intercept'), [origin]);
  assert.deepEqual(bios.texts('navigate'), ['/os/']);
});

async function halted(page) {
  await page.until(
    () => document.querySelector('[data-step="packages"]').dataset.state === 'failed'
  );
  return page.evaluate(() => ({
    error: document.querySelector('[data-step="packages"] output').value,
    seed: document.querySelector('[data-step="seed"]').dataset.state,
    progress: document.querySelector('progress').value,
    path: location.pathname,
  }));
}

test('halts at the packages step when npm cannot deliver a tarball', async (t) => {
  const page = await chrome.page(t);
  chrome.cdn.status = 404;
  await page.goto('/');

  const state = await halted(page);
  assert.match(
    state.error,
    /^404 https:\/\/registry\.npmjs\.org\/@ai-ecoverse\/[\w-]+\/-\/[\w.-]+\.tgz$/
  );
  assert.deepEqual([state.seed, state.progress, state.path], [undefined, 2, '/']);
});

test('halts at the packages step when a tarball fails its integrity check', async (t) => {
  const page = await chrome.page(t);
  chrome.cdn.corrupt = true;
  await page.goto('/');

  const state = await halted(page);
  assert.match(state.error, /^integrity mismatch for node_modules\/@ai-ecoverse\/[\w-]+$/);
  assert.deepEqual([state.seed, state.progress, state.path], [undefined, 2, '/']);
  const opfs = await page.evaluate(async () => {
    const names = [];
    for await (const name of (await navigator.storage.getDirectory()).keys()) names.push(name);
    return names;
  });
  assert.ok(!opfs.includes('node_modules'));
});

test('goes on under the active worker when an updated one waits and never activates', async (t) => {
  const page = await chrome.page(t);
  await boot(page);
  const current = await readFile(new URL('../../src/sw.js', import.meta.url), 'utf8');
  const stuck = current
    .replace('.then(() => self.skipWaiting())', '')
    .replace('    self.skipWaiting();\n    return;', '    return;');
  assert.notEqual(stuck, current);
  chrome.overrides.set('/sw.js', stuck);
  const bios = await watch(page);
  const warnings = [];
  const off = chrome.cdp.on(({ method, params }) => {
    if (method === 'Runtime.consoleAPICalled' && params.type === 'warning')
      warnings.push(params.args.map((arg) => arg.value).join(' '));
  });
  const started = Date.now();
  await boot(page);
  off();
  chrome.overrides.delete('/sw.js');
  assert.deepEqual(bios.states(), booted);
  assert.ok(Date.now() - started < 60000);
  assert.deepEqual(
    warnings.filter((text) => text.startsWith('bios:')),
    [
      `bios: ${new URL('sw.js', chrome.url).href} is still installed, going on under the active worker`,
    ]
  );
  assert.deepEqual(page.errors, []);
});

async function uncontrolledReload(page, marker) {
  const os = new URL('../../src/seed/', import.meta.url);
  for (const name of ['index.html', 'os.css', 'start.js'])
    chrome.overrides.set(`/os/${name}`, await readFile(new URL(name, os), 'utf8'));
  await page.evaluate(async (marker) => {
    if (marker) sessionStorage.setItem('slicc-os.uncontrolled', String(Date.now()));
    else sessionStorage.removeItem('slicc-os.uncontrolled');
    for (const registration of await navigator.serviceWorker.getRegistrations())
      await registration.unregister();
    window.before765 = true;
  }, marker);
  const before = chrome.requests.length;
  await page.send('Page.navigate', { url: new URL('/os/index.html', chrome.url).href });
  return before;
}

test('an /os/ page that loads without seven’s service worker goes back through the BIOS once and ends booted, not stalled (#765)', async (t) => {
  const page = await chrome.page(t);
  await boot(page);
  const before = await uncontrolledReload(page, false);
  await page.within(
    60000,
    () =>
      !window.before765 &&
      location.pathname.startsWith('/os/') &&
      !!navigator.serviceWorker.controller &&
      !!document
        .querySelector('slicc-app')
        ?.dock?.api.panels.some((panel) => panel.id.startsWith('terminal:'))
  );
  const seen = chrome.requests.slice(before);
  assert.ok(seen.includes('/os/start.js'), 'seven’s start loaded without the worker');
  assert.ok(seen.includes('/bios.js'), 'the page went back through the BIOS');
  assert.equal(await page.evaluate(() => sessionStorage.getItem('slicc-os.uncontrolled')), null);
  assert.deepEqual(page.errors, []);
});

async function shots(page, name) {
  for (const [color, width] of [
    ['light', 1280],
    ['dark', 1280],
    ['light', 420],
  ]) {
    await page.send('Emulation.setEmulatedMedia', {
      features: [{ name: 'prefers-color-scheme', value: color }],
    });
    await page.send('Emulation.setDeviceMetricsOverride', {
      width,
      height: 800,
      deviceScaleFactor: 1,
      mobile: false,
    });
    await page.screenshot(new URL(`${name}-${color}-${width}.png`, page.dir));
  }
  await page.send('Emulation.clearDeviceMetricsOverride');
  await page.send('Emulation.setEmulatedMedia', { features: [] });
}

test('the BIOS restores an incomplete host check once and reaches the terminal without a manual reload', async (t) => {
  const page = await chrome.page(t);
  const policy = '/seed/seven-host.js';
  const [release, current] = RELEASE;
  const broken = "import './handoff.js'; export {};";
  const notes = [];
  t.after(seedRepairNotes(chrome.cdp, (line) => notes.push(line)));
  const restore = () => {
    chrome.overrides.delete(policy);
    chrome.overrides.set(...RELEASE);
  };
  t.after(restore);
  await page.expose('repairingHost', restore);
  chrome.overrides.set(policy, broken);
  chrome.overrides.set(release, 'VERSION_ID=3.7.5\n');
  await page.init(() => {
    if (location.pathname.startsWith('/os/') && !sessionStorage.getItem('slicc-os.uncontrolled'))
      void window.repairingHost('{}');
  });
  await page.goto('/');
  await page.within(120000, () =>
    document
      .querySelector('slicc-app')
      ?.dock?.api?.panels.some((panel) => panel.id.startsWith('terminal:'))
  );
  const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');
  const before = sha(broken.replace('./handoff.js', '/os/handoff.js'));
  const restored = await page.evaluate(async () => (await fetch('./seven-host.js')).text());
  const expected = [
    `seed repair: ./seven-host.js served=${before} expected=unknown cause=missing-exports`,
    `seed repair: version installed=3.7.5 expected=${/^VERSION_ID=(.+)$/m.exec(current)[1]}`,
    `seed repair: ./seven-host.js served=${before} expected=${sha(restored)}`,
  ];
  assert.deepEqual(notes, expected);
  assert.equal(chrome.requests.filter((path) => path === policy).length, 2);
  assert.equal(await page.evaluate(() => sessionStorage.getItem('slicc-os.uncontrolled')), null);
  assert.deepEqual(page.errors, []);
});

test('the BIOS restores a UI module that doesn’t parse once and reaches the terminal without a manual reload', async (t) => {
  const page = await chrome.page(t);
  const module = '/seed/os.js';
  const broken = 'console.log(1, 2;\n';
  const notes = [];
  const parsed = [];
  t.after(seedRepairNotes(chrome.cdp, (line) => notes.push(line)));
  const stopParses = await parseFailures(chrome.cdp, page, (line) => parsed.push(line));
  const restore = () => chrome.overrides.delete(module);
  t.after(restore);
  await page.expose('repairingOs', restore);
  chrome.overrides.set(module, broken);
  await page.init(() => {
    if (location.pathname === '/os/' && !sessionStorage.getItem('slicc-os.uncontrolled'))
      void window.repairingOs('{}');
  });
  await page.goto('/');
  await page.within(120000, () =>
    document
      .querySelector('slicc-app')
      ?.dock?.api?.panels.some((panel) => panel.id.startsWith('terminal:'))
  );
  await stopParses();
  assert.deepEqual(notes, [
    'seed repair: ./os.js cause=os-import-rejected error=SyntaxError message=missing ) after argument list',
  ]);
  assert.equal(chrome.requests.filter((path) => path === module).length, 2);
  const sha = (text) => createHash('sha256').update(text).digest('hex');
  const shipped = sha(await readFile(new URL('../../src/seed/os.js', import.meta.url)));
  assert.equal(parsed.length, 1, parsed.join('\n'));
  assert.match(
    parsed[0],
    /^module parse failure: \/os\/os\.js \(V8 hash \S+, length 18, ends at \d+:\d+\); /
  );
  const sides = `; parsed sha256=${sha(broken)} length=18; served now 200 sha256=`;
  assert.ok(parsed[0].includes(sides), parsed[0]);
  assert.ok(
    parsed[0].endsWith(`; installed sha256=${shipped}; ledger sha256=${shipped}`),
    parsed[0]
  );
  await page.within(120000, () => sessionStorage.getItem('slicc-os.uncontrolled') === null);
  assert.deepEqual(page.errors, []);
});

test('a boot that fails while it runs shows the error, not a claim about its files', async (t) => {
  const page = await chrome.page(t);
  chrome.overrides.set('/seed/os.js', "throw new Error('the UI failed on purpose');\n");
  await page.goto('/');
  const text = await page.until(() => document.querySelector('[data-refused] p')?.textContent);
  assert.equal(text, 'SLICC stopped while starting: Error: the UI failed on purpose');
  await shots(page, 'start-failed');
});

test('a boot that fails with no answer from the service worker claims nothing about its files', async (t) => {
  const page = await chrome.page(t);
  chrome.overrides.set('/seed/os.js', "throw new Error('the UI failed on purpose');\n");
  await page.init(() => {
    const send = globalThis.fetch.bind(globalThis);
    globalThis.fetch = (input, init) =>
      String(input).endsWith('/__slicc/integrity')
        ? Promise.reject(new TypeError('no answer'))
        : send(input, init);
  });
  await page.goto('/');
  const text = await page.until(() => document.querySelector('[data-refused] p')?.textContent);
  assert.equal(text, 'SLICC stopped while starting: Error: the UI failed on purpose');
});

test('an /os/ page that is still without its service worker after one trip through the BIOS stops there and says why, with no second trip (#765)', async (t) => {
  const page = await chrome.page(t);
  await boot(page);
  const before = await uncontrolledReload(page, true);
  await page.within(30000, () => !window.before765 && !!document.querySelector('[data-refused]'));
  assert.equal(await page.evaluate(() => location.pathname), '/os/index.html');
  assert.equal(
    await page.evaluate(() => document.querySelector('[data-refused] p').textContent),
    'SLICC’s service worker isn’t running in this page, so SLICC couldn’t load its code. Reloading goes through the BIOS, which starts it again.'
  );
  await shots(page, 'start-no-worker');
  assert.equal(chrome.requests.slice(before).includes('/bios.js'), false, 'no second trip');
});
