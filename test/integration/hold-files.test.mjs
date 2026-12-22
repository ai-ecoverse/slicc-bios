import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { test } from 'node:test';
import { KernelFiles } from '@ai-ecoverse/slicc-spectrum/kernel';
import { remove, write } from '../../src/seed/update.js';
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

const TIMEOUT = { timeout: 60000 };
const SEED = new URL('../../src/seed/', import.meta.url);
const FILE = 'opt/agent/package.json';

const PAGES = { 'follower.js': 'preparer', 'join.js': 'preparing' };
const KERNEL =
  'export const createKernel = (options) => options; export const fetchTransport = () => null;';

function stub(page, specifier) {
  if (specifier === '@ai-ecoverse/slicc-kernel') return KERNEL;
  const source = readFileSync(new URL(page, SEED), 'utf8');
  const [, names = ''] =
    new RegExp(`^import \\{([^}]*)\\} from '${specifier}';$`, 'm').exec(source) ?? [];
  const list = names.split(',').map((name) => name.trim());
  return list
    .filter(Boolean)
    .map((name) => `export const ${name} = () => true;`)
    .join('\n');
}

registerHooks({
  resolve(specifier, context, next) {
    const page = Object.keys(PAGES).find(
      (name) => context.parentURL === new URL(`${name}?hold`, SEED).href
    );
    if (!page) return next(specifier, context);
    const source = encodeURIComponent(stub(page, specifier));
    return { url: `data:text/javascript,${source}`, shortCircuit: true };
  },
});

for (const [page, prepare] of Object.entries(PAGES))
  test(`the kernel ${page} starts to install the agent may hold files, like the one the main page starts`, async (t) => {
    t.after(() => {
      delete globalThis.location;
      delete globalThis.document;
    });
    globalThis.location = new URL('https://fixture.invalid/os/');
    globalThis.document = {};
    const module = await import(new URL(`${page}?hold`, SEED));
    const options = await module[prepare](root, { install: async (start) => start() })();
    assert.equal(options.holdFiles, true);
  });

for (const [what, change, left] of [
  ['replaces', () => write(root, FILE, '{}\n'), '{}\n'],
  ['removes', () => remove(root, FILE), null],
])
  test(
    `a page without a kernel that ${what} a file asks first: the program that has it open gets ESTALE on its next write`,
    TIMEOUT,
    async (t) => {
      await profile();
      await put(FILE, '{"old":1}\n');
      const finish = await holding(await kernelTab(t), `/${FILE}`);
      const asked = asks(t);
      await change();
      assert.deepEqual(asked(), [`/${FILE}`]);
      assert.equal(await finish(), 'ESTALE');
      assert.equal(await read(FILE), left);
    }
  );

test(
  'Save in Files replaces a file a program has open: the program gets ESTALE on its next write, and the saved text stays',
  TIMEOUT,
  async (t) => {
    await profile();
    await put('home/notes.txt', 'old notes\n');
    const files = new KernelFiles(root);
    const model = askingFiles({ files, name: 'model' });
    const finish = await holding(await kernelTab(t), '/home/notes.txt');
    const asked = asks(t);
    await model.files.write('/home/notes.txt', 'saved notes\n');
    assert.deepEqual(asked(), ['/home/notes.txt']);
    assert.equal(await finish(), 'ESTALE');
    assert.equal(await model.files.read('/home/notes.txt'), 'saved notes\n');
    await model.files.remove('/home/notes.txt');
    assert.deepEqual(asked(), ['/home/notes.txt', '/home/notes.txt']);
    assert.equal(await read('home/notes.txt'), null);
    assert.equal(model.name, 'model');
  }
);

test(
  'a page that can’t ask because of an older tab writes and removes directly, says in plain words when a program holds the file, and asks again after a minute',
  TIMEOUT,
  async (t) => {
    t.mock.method(console, 'warn', () => {});
    await profile();
    await put(FILE, '{"old":1}\n');
    await fakeTab(t, { speaks: false });
    const asked = asks(t);
    const held = async () => {
      throw new DOMException('held', 'NoModificationAllowedError');
    };
    const dir = await (await root.getDirectoryHandle('opt')).getDirectoryHandle('agent');
    t.mock.method(
      Object.getPrototypeOf(await dir.getFileHandle('package.json')),
      'createWritable',
      held
    );
    t.mock.method(Object.getPrototypeOf(dir), 'removeEntry', held);
    const refusal = {
      name: 'NoModificationAllowedError',
      message: `A program has /${FILE} open, so SLICC can't change it yet. Close that program, then try again.`,
    };
    await assert.rejects(write(root, FILE, '{}\n'), refusal);
    await assert.rejects(remove(root, FILE), refusal);
    assert.equal(await read(FILE), '{"old":1}\n');
    assert.deepEqual(asked(), [`/${FILE}`]);
    const later = Date.now() + 61_000;
    t.mock.method(Date, 'now', () => later);
    await assert.rejects(write(root, FILE, '{}\n'), refusal);
    assert.deepEqual(asked(), [`/${FILE}`, `/${FILE}`]);
  }
);
