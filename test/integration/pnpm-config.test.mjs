import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ready, run, shows } from './bios.mjs';
import { chrome, offer, serve, sh, XXD } from './packages-fixture.mjs';

const FILE = '~/.config/pnpm/config.yaml';
const OURS = "minimumReleaseAgeExclude:\n  - '@ai-ecoverse/*'\n";
const THEIRS = '# mine\nfetchRetries: 3';
const PROMPT = ['slicc:/home# '];

test('in root’s terminal, npm install -g of an @ai-ecoverse package at latest takes a version from today, and a pnpm config of root’s own stays as it is', {
  timeout: 15 * 60 * 1000,
}, async (t) => {
  const page = await chrome.page(t);
  offer({ [XXD]: '9.2.1172-1' });
  let latest;
  await serve(XXD, ({ 'dist-tags': tags, time }) => {
    latest = tags.latest;
    time[latest] = new Date().toISOString();
    time.modified = time[latest];
  });
  await page.init('() => { globalThis.sliccKernelDebug = true; }');
  await page.goto('/#users=enforce');
  await ready(page, PROMPT);
  assert.equal(await sh(page, 'echo "$HOME"'), '/root\nstatus=0');
  await run(page, 'echo "at home in $HOME"');
  await shows(page, 'at home in /root');
  assert.equal(await sh(page, `cat ${FILE}`), `${OURS}status=0`);
  const read = await sh(page, 'pnpm config get minimumReleaseAgeExclude');
  assert.match(read, /@ai-ecoverse\/\*/, `pnpm reads ${FILE}: ${read}`);
  await run(page, `npm install -g ${XXD}@latest; echo "installed $((40+$?))"`);
  await shows(page, 'installed 40', 300000);
  const listed = await sh(page, 'pnpm list -g --depth=0');
  assert.ok(listed.includes(latest), `root has ${latest}: ${listed}`);

  assert.equal(await sh(page, `printf %s '${THEIRS}' > ${FILE}`), 'status=0');
  await page.reload();
  await ready(page, PROMPT);
  assert.equal(await sh(page, `cat ${FILE}`), `${THEIRS}status=0`);
  assert.deepEqual(page.errors, []);
});
