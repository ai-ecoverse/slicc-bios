import assert from 'node:assert/strict';
import { test } from 'node:test';
import { actPackage, ready, toolsSettled } from './bios.mjs';
import { chrome, npm, REGISTRY, sh, XXD } from './npm-preflight-fixture.mjs';

const DIG = '@ai-ecoverse/wasi-dig';
const JQ = '@ai-ecoverse/wasm-jq';
const BEFORE = { [XXD]: '9.2.1172-1', [DIG]: '0.1.0-3', [JQ]: '1.8.2-5' };
const NOW = { [XXD]: '9.2.1192-1', [DIG]: '0.1.0-4', [JQ]: '1.8.2-6' };
const PROMPT = ['slicc:/home# '];
const WAIT = 5 * 60 * 1000;

const row = (page, id) =>
  page.evaluate(
    (id) =>
      document
        .querySelector('slicc-app')
        .model.updates.packages()
        .find((item) => item.id === id),
    id
  );

const reaches = (page, id, state) =>
  page.within(
    WAIT,
    ([id, state]) =>
      document
        .querySelector('slicc-app')
        .model.updates.packages()
        .some((item) => item.id === id && item.state === state && !item.registry),
    [id, state]
  );

const refused = (page) =>
  page.evaluate(
    (url) =>
      fetch(url, { headers: { 'if-none-match': '"old"' } }).then(
        ({ status }) => `npm answered ${status}`,
        (error) => error.message
      ),
    `${REGISTRY}${XXD}`
  );

test('without the extension, on an npm that refuses preflights, a release published after pnpm saved npm’s metadata still reaches SLICC’s own tools at start, an optional package and a cone’s own copy', {
  timeout: 30 * 60 * 1000,
}, async (t) => {
  const page = await chrome.page(t);
  npm.latest = BEFORE;
  chrome.overrides.set(
    '/packages/optional/catalog.json',
    JSON.stringify({ [XXD]: { id: 'xxd', label: 'xxd' }, [DIG]: { id: 'dig', label: 'dig' } })
  );
  await page.init('() => { globalThis.sliccKernelDebug = true; }');
  await page.goto('/#users=enforce');
  await ready(page, PROMPT);
  await toolsSettled(page);
  const jq = await row(page, 'tools:jq');
  assert.equal(jq.version, BEFORE[JQ], JSON.stringify(jq));
  await reaches(page, 'xxd', 'available');
  assert.equal(await actPackage(page, 'xxd'), 'ok');
  const added = await sh(page, `pnpm add -g ${DIG}@${BEFORE[DIG]} 2>&1`, 'cone');
  assert.match(added, /status=0$/, added);
  assert.equal(await refused(page), 'Failed to fetch');
  assert.equal(npm.preflights.length, 1, npm.preflights.join('\n'));
  npm.preflights.length = 0;

  npm.latest = NOW;
  await page.reload();
  await ready(page, PROMPT);
  await toolsSettled(page);
  const said = {};
  for (const id of ['xxd', 'dig']) {
    await reaches(page, id, 'outdated');
    said[id] = await actPackage(page, id, 'update');
  }
  const rows = {};
  for (const id of ['tools:jq', 'xxd', 'dig']) {
    const { version, installs, error } = await row(page, id);
    rows[id] = { version, users: installs?.map(({ user }) => user ?? 'root'), error };
  }
  assert.deepEqual(
    { said, rows, preflights: npm.preflights },
    {
      said: { xxd: 'ok', dig: 'ok' },
      rows: {
        'tools:jq': { version: NOW[JQ], users: undefined, error: null },
        xxd: { version: NOW[XXD], users: ['root'], error: null },
        dig: { version: NOW[DIG], users: ['cone'], error: null },
      },
      preflights: [],
    }
  );
  assert.deepEqual(page.errors, []);
});
