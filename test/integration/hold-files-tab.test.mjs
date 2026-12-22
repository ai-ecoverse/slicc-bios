import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { ready, run, shows } from './bios.mjs';
import { launch } from './chrome.mjs';

const chrome = await launch({ tools: false, timeout: 120000 });
after(() => chrome.close());

const SCRIPT = '/home/save-job.sh';
const FOLDER = '/home/held-folder';
const PADDING = `# ${'x'.repeat(98)}\n`.repeat(400);
const script = (last) =>
  `echo started-$((40 + 2))\nuntil [ -e /home/save-go ]; do sleep 0.1; done\n${PADDING}echo ${last}-$((40 + 2))\n`;

const files = (page, op, ...args) =>
  page.evaluate(
    (op, args) =>
      document
        .querySelector('slicc-app')
        .model.files[op](...args)
        .then(
          (value) => value ?? 'done',
          (error) => `${error.name}: ${error.message}`
        ),
    op,
    args
  );

const removed = (page, path) =>
  page.evaluate(async (path) => {
    const root = await navigator.storage.getDirectory();
    const [parent, name] = path.split('/').filter(Boolean);
    return (await root.getDirectoryHandle(parent)).removeEntry(name, { recursive: true }).then(
      () => 'removed',
      (error) => error.name
    );
  }, path);

function occupy(path) {
  const program = `
    let file = null;
    const open = async (path) => {
      let dir = await navigator.storage.getDirectory();
      const names = path.split('/').filter(Boolean);
      const name = names.pop();
      for (const part of names) dir = await dir.getDirectoryHandle(part);
      file = await (await dir.getFileHandle(name)).createSyncAccessHandle({ mode: 'readwrite-unsafe' });
      return 'open';
    };
    const close = async () => (file.close(), 'closed');
    onmessage = ({ data }) => (data ? open(data) : close()).then(postMessage, (error) => postMessage(String(error)));
  `;
  const worker = new Worker(URL.createObjectURL(new Blob([program])));
  window.program = (message) =>
    new Promise((resolve) => {
      worker.onmessage = ({ data }) => resolve(data);
      worker.postMessage(message);
    });
  return window.program(path);
}

test('the page’s kernel may hold the files programs have open, also when it starts through the storage update; Save in Files leaves a script bash is running alone, a Save Chrome refuses changes nothing and names the file, and a folder with such a file in it is removed whole or not at all', {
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

  assert.equal(await files(page, 'write', SCRIPT, script('finished')), 'done');
  await run(page, `bash ${SCRIPT}`);
  await shows(page, 'started-42');
  assert.equal(await files(page, 'write', SCRIPT, script('saved')), 'done');
  assert.equal(await files(page, 'write', '/home/save-go', ''), 'done');
  await shows(page, 'saved-42');

  const inside = ['a.txt', 'b.txt', 'c.txt'].map((name) => `${FOLDER}/${name}`);
  for (const path of inside) assert.equal(await files(page, 'write', path, `${path}\n`), 'done');
  assert.equal(await page.evaluate(occupy, inside[1]), 'open');
  assert.equal(
    await files(page, 'write', inside[1], 'saved\n'),
    `NoModificationAllowedError: A program has ${inside[1]} open, so SLICC can't change it yet. Close that program, then try again.`
  );
  assert.equal(await removed(page, FOLDER), 'NoModificationAllowedError');
  for (const path of inside) assert.equal(await files(page, 'read', path), `${path}\n`);

  assert.equal(await page.evaluate(() => window.program(null)), 'closed');
  assert.equal(await files(page, 'write', inside[1], 'saved\n'), 'done');
  assert.equal(await files(page, 'read', inside[1]), 'saved\n');
  assert.equal(await removed(page, FOLDER), 'removed');
  assert.equal(await files(page, 'read', inside[0]), `Error: ENOENT: ${inside[0]}`);
});
