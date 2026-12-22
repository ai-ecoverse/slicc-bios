import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ready, run, shows } from './bios.mjs';
import { chrome, npm, sh, XXD } from './npm-preflight-fixture.mjs';

const FILE = '~/.config/pnpm/config.yaml';
const OURS = "minimumReleaseAgeExclude:\n  - '@ai-ecoverse/*'\n";
const THEIRS = '# mine\nfetchRetries: 3';
const PROMPT = ['slicc:/home# '];
const [OLD, NEW] = ['9.2.1172-1', '9.2.1192-1'];

async function typed(page, step) {
  await run(page, `npm install -g ${XXD}@latest; echo "$((step=${step})) npm ended"`);
  await shows(page, `${step} npm ended`, 5 * 60 * 1000);
  const listed = await sh(page, 'pnpm list -g --depth=0');
  return /@ai-ecoverse\/wasm-xxd[@ ](\S+)/.exec(listed)?.[1] ?? listed;
}

test('in root’s terminal, npm install -g of an @ai-ecoverse package at latest replaces the installed version with one from today, on an npm that refuses preflights, and a pnpm config of root’s own stays as it is', {
  timeout: 20 * 60 * 1000,
}, async (t) => {
  const page = await chrome.page(t);
  npm.latest = { [XXD]: OLD };
  chrome.overrides.set(
    '/packages/optional/catalog.json',
    JSON.stringify({ [XXD]: { id: 'xxd', label: 'xxd' } })
  );
  await page.init('() => { globalThis.sliccKernelDebug = true; }');
  await page.goto('/#users=enforce');
  await ready(page, PROMPT);
  assert.equal(await sh(page, 'echo "$HOME"'), '/root\nstatus=0');
  await run(page, 'echo "at home in $HOME"');
  await shows(page, 'at home in /root');
  assert.equal(await sh(page, `cat ${FILE}`), `${OURS}status=0`);
  const read = await sh(page, 'pnpm config get minimumReleaseAgeExclude');
  assert.match(read, /@ai-ecoverse\/\*/, `pnpm reads ${FILE}: ${read}`);
  assert.equal(await typed(page, 1), OLD);

  npm.latest = { [XXD]: NEW };
  npm.today = true;
  assert.equal(await typed(page, 2), NEW);
  assert.deepEqual(npm.preflights, []);

  assert.equal(await sh(page, `printf %s '${THEIRS}' > ${FILE}`), 'status=0');
  await page.reload();
  await ready(page, PROMPT);
  assert.equal(await sh(page, `cat ${FILE}`), `${THEIRS}status=0`);
  assert.deepEqual(page.errors, []);
});
