import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { boot } from './bios.mjs';
import { debug, missingText, NEEDS_TARBALL, PROGRAMS, patchedKernel, place, sh } from './boxes.mjs';
import { launch } from './chrome.mjs';

const chrome = await launch({ tools: false });
after(() => chrome.close());

async function seven(t) {
  const page = await chrome.page(t);
  await page.init(debug);
  await patchedKernel(chrome);
  await boot(page);
  for (const [name, { bytes }] of Object.entries(PROGRAMS))
    await place(page, `/home/${name}`, bytes);
  const chmod = await sh(page, `chmod 755 ${Object.keys(PROGRAMS).join(' ')}`);
  assert.equal(chmod.status, 0, chmod.stderr);
  return page;
}

test('slicc-runtime-missing names the runtime each format needs', async (t) => {
  const page = await seven(t);
  for (const name of Object.keys(PROGRAMS)) {
    const run = await sh(page, `slicc-runtime-missing ./${name}`);
    assert.equal(run.status, 126, `${name}: ${run.stderr}`);
    assert.equal(run.stderr, missingText(`./${name}`, name));
  }
  const shell = await sh(page, 'printf "echo hi\\n" > s.sh && slicc-runtime-missing ./s.sh');
  assert.equal(shell.status, 126);
  assert.equal(shell.stderr, "./s.sh: seven doesn't know how to run this file\n");
});

test('running a binary without its runtime says what to install', {
  skip: NEEDS_TARBALL,
}, async (t) => {
  const page = await seven(t);
  for (const id of ['elf-aarch64', 'elf-x86-64', 'pe-mz', 'macho-arm64', 'macho-fat']) {
    const rule = await sh(page, `cat /proc/sys/fs/binfmt_misc/${id}`);
    assert.equal(rule.status, 0, rule.stderr);
    assert.match(rule.stdout, /^enabled$/m, rule.stdout);
    assert.match(rule.stdout, /^package \/os\/runtimes\/slicc-runtime-missing$/m, rule.stdout);
  }
  for (const name of Object.keys(PROGRAMS)) {
    const run = await sh(page, `./${name} --flag`);
    assert.equal(run.status, 126, `${name}: ${run.stderr}`);
    assert.equal(run.stderr, missingText(`./${name}`, name));
  }
  const path = await sh(
    page,
    'mkdir -p bin && cp hello64.exe bin/tool && PATH=$PWD/bin:$PATH tool'
  );
  assert.equal(path.status, 126, path.stderr);
  assert.equal(path.stderr, missingText('tool', 'hello64.exe'));
});
