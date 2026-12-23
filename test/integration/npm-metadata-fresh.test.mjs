import assert from 'node:assert/strict';
import { test } from 'node:test';
import { actPackage, ready, run, shows } from './bios.mjs';
import { chrome, npm, sh, XXD } from './npm-preflight-fixture.mjs';

const DIG = '@ai-ecoverse/wasi-dig';
const BEFORE = { [XXD]: '9.2.1172-1', [DIG]: '0.1.0-3' };
const NOW = { [XXD]: '9.2.1192-1', [DIG]: '0.1.0-4' };
const PROMPT = ['slicc:/home# '];
const FORGET = 'ls -d ~/.cache/pnpm/*/metadata && rm -rf ~/.cache/pnpm';
const METADATA = [XXD, DIG].map((name) => `/${name}`);

const reaches = (page, id, state) =>
  page.within(
    5 * 60 * 1000,
    ([id, state]) =>
      document
        .querySelector('slicc-app')
        .model.updates.packages()
        .some((item) => item.id === id && item.state === state && !item.registry),
    [id, state]
  );

async function done(page, line, user) {
  const said = await sh(page, line, user);
  assert.match(said, /status=0$/, `${line}: ${said}`);
  return said;
}

const installed = async (page) =>
  Object.fromEntries(
    [
      ...(await done(page, 'pnpm list -g --depth=0')).matchAll(
        /(@ai-ecoverse\/(?:wasm-xxd|wasi-dig))[@ ](\S+)/g
      ),
    ].map(([, name, version]) => [name, version])
  );

const asked = () => npm.sent.filter(([, path]) => METADATA.includes(path));

test('without the extension, a release published while the browser still keeps npm’s metadata reaches Update and npm install -g …@latest in root’s terminal, even when pnpm saved none of its own, and asking again costs npm’s 304s', {
  timeout: 20 * 60 * 1000,
}, async (t) => {
  const page = await chrome.page(t);
  npm.latest = BEFORE;
  chrome.overrides.set(
    '/packages/optional/catalog.json',
    JSON.stringify({ [XXD]: { id: 'xxd', label: 'xxd' } })
  );
  await page.init('() => { globalThis.sliccKernelDebug = true; }');
  await page.goto('/#users=enforce');
  await ready(page, PROMPT);
  await reaches(page, 'xxd', 'available');
  const started = Date.now();
  assert.equal(await actPackage(page, 'xxd'), 'ok');
  await done(page, `pnpm add -g ${DIG}@${BEFORE[DIG]} 2>&1`, 'cone');
  await done(page, FORGET);

  npm.latest = NOW;
  npm.sent.length = 0;
  assert.equal(await actPackage(page, 'xxd', 'refresh'), 'ok');
  await reaches(page, 'xxd', 'outdated');
  const said = await actPackage(page, 'xxd', 'update');
  await run(page, `npm install -g ${DIG}@latest; echo "$((step=1)) npm ended"`);
  await shows(page, '1 npm ended', 5 * 60 * 1000);
  const took = Date.now() - started;
  assert.ok(took < 300000, `the browser’s copy was still fresh, ${took} ms after pnpm first asked`);
  assert.deepEqual({ said, installed: await installed(page) }, { said: 'ok', installed: NOW });

  await done(page, FORGET);
  npm.sent.length = 0;
  for (const name of [XXD, DIG]) await done(page, `pnpm add -g ${name}@${NOW[name]} 2>&1`);
  const again = asked();
  console.log(`asked again: ${JSON.stringify(again)}`);
  assert.deepEqual([...new Set(again.map(([, path]) => path))].sort(), [...METADATA].sort());
  assert.deepEqual([...new Set(again.map(([status, , bytes]) => `${status} ${bytes}`))], ['304 0']);
  assert.deepEqual(
    npm.sent.filter(([, path]) => path.endsWith('.tgz')),
    []
  );
  assert.deepEqual(npm.preflights, []);
  assert.deepEqual(page.errors, []);
});
