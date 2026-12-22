import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { ready, run, shows } from './bios.mjs';
import { launch } from './chrome.mjs';

const chrome = await launch({ tools: false, timeout: 120000 });
after(() => chrome.close());

const NOTES = '/home/hold-notes.txt';

const read = (page) =>
  page.evaluate((path) => document.querySelector('slicc-app').model.files.read(path), NOTES);

test('the page’s kernel may hold the files programs have open, also when it starts through the storage update, and Save in Files replaces such a file: the program’s next write fails and the saved text stays', {
  timeout: 10 * 60 * 1000,
}, async (t) => {
  const page = await chrome.page(t);
  await page.init(() => {
    window.sliccKernelDebug = true;
    window.kernelOptions = [];
    window.sliccCutoverKernel = (create) => (options) => {
      window.kernelOptions.push({
        holdFiles: options.holdFiles,
        cutover: options.cutover?.protocol,
      });
      return create(options);
    };
    window.sliccCutoverKernel.protocol = 'slicc7-cutover-v0';
  });
  await page.goto('/');
  await ready(page);
  assert.deepEqual(await page.evaluate(() => window.kernelOptions), [
    { holdFiles: true, cutover: 'slicc7-cutover-v0' },
  ]);

  await run(page, `echo first > ${NOTES} && exec 3>>${NOTES} && echo open-$((40 + 2))`);
  await shows(page, 'open-42');
  assert.equal(await read(page), 'first\n');
  await page.evaluate(
    (path) => document.querySelector('slicc-app').model.files.write(path, 'saved\n'),
    NOTES
  );
  await run(page, 'printf LATE >&3 || echo refused-$((40 + 2))');
  await shows(page, 'refused-42');
  await shows(page, 'Stale file handle');
  assert.equal(await read(page), 'saved\n');
});
