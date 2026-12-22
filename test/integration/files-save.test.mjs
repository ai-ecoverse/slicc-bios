import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { gunzipSync } from 'node:zlib';
import { KernelFiles } from '@ai-ecoverse/slicc-spectrum/kernel';
import { unpackTar } from 'modern-tar';
import { download } from '../../node_modules/@ai-ecoverse/slicc-shared-web/harness/cdn.mjs';
import { askingFiles } from '../../src/seed/writers.js';
import {
  asks,
  fakeTab,
  holding,
  kernelTab,
  profile,
  put,
  read,
  root,
} from './installer-release-fixture.mjs';

const BASH = 'node_modules/@ai-ecoverse/wasm-bash';
const LOCK = new URL('../../src/packages/package-lock.json', import.meta.url);
const SCRIPT = '/home/job.sh';
const NOTES = '/home/notes.txt';
const PADDING = `# ${'x'.repeat(98)}\n`.repeat(400);
const script = (last) =>
  `echo started > /home/started\nuntil [ -e /home/go ]; do :; done\n${PADDING}echo ${last}\n`;

async function bashIn(kernel) {
  const { resolved } = JSON.parse(await readFile(LOCK, 'utf8')).packages[BASH];
  for (const { header, data } of await unpackTar(gunzipSync(await download(resolved))))
    if (header.type === 'file')
      await kernel.writeFile(`/${BASH}/${header.name.replace(/^package\//, '')}`, data);
}

const filesOf = () => askingFiles({ files: new KernelFiles(root) }).files;

async function refusing(t, refused) {
  const file = await (await root.getDirectoryHandle('home')).getFileHandle('notes.txt');
  const proto = Object.getPrototypeOf(file);
  const { createWritable } = proto;
  t.mock.method(proto, 'createWritable', function (...args) {
    if (refused()) throw new DOMException('held', 'NoModificationAllowedError');
    return createWritable.apply(this, args);
  });
}

async function started(running) {
  let ended = null;
  void running.then(({ status, stderr }) => (ended = `${status}: ${stderr}`));
  const until = Date.now() + 20000;
  while ((await read('home/started')) === null) {
    if (ended) throw new Error(`bash ended before the script started, with ${ended}`);
    if (Date.now() > until) throw new Error('the script did not start within 20 s');
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

test('Save in Files on a script bash is running leaves the run alone: bash reads on and finishes the script', {
  timeout: 60000,
}, async (t) => {
  await profile();
  await put(SCRIPT, script('finished'));
  const kernel = await kernelTab(t);
  await bashIn(kernel);
  const running = kernel.run(['bash', SCRIPT], { cwd: '/' });
  await started(running);
  const asked = asks(t);
  const files = filesOf();
  await files.write(SCRIPT, script('finished-as-saved'));
  await kernel.writeFile('/home/go', '');
  const { status, stdout, stderr } = await running;
  assert.deepEqual(
    { status, stdout, stderr },
    { status: 0, stdout: 'finished-as-saved\n', stderr: '' }
  );
  assert.deepEqual(asked(), []);
  assert.equal(await files.read(SCRIPT), script('finished-as-saved'));
});

test('Save in Files that is refused because a program has the file open for writing asks for the file and is done once more: the program gets ESTALE on its next write', {
  timeout: 60000,
}, async (t) => {
  await profile();
  await put(NOTES, 'old notes\n');
  const finish = await holding(await kernelTab(t), NOTES);
  const asked = asks(t);
  const tries = [];
  await refusing(t, () => {
    tries.push(asked().length);
    return !asked().length;
  });
  await filesOf().write(NOTES, 'saved\n');
  assert.deepEqual(tries, [0, 1], 'refused before the request, done after it');
  assert.equal(await finish(), 'ESTALE');
  assert.equal(await read(NOTES), 'saved\n');
});

test('Save in Files that stays refused says which file a program has open and leaves it as it was', {
  timeout: 60000,
}, async (t) => {
  t.mock.method(console, 'warn', () => {});
  await profile();
  await put(NOTES, 'old notes\n');
  await fakeTab(t, { speaks: false });
  let tries = 0;
  await refusing(t, () => (tries += 1));
  await assert.rejects(filesOf().write(NOTES, 'saved\n'), {
    name: 'NoModificationAllowedError',
    message: `A program has ${NOTES} open, so SLICC can't change it yet. Close that program, then try again.`,
  });
  assert.equal(tries, 2);
  assert.equal(await read(NOTES), 'old notes\n');
});
