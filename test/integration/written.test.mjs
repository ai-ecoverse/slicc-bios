import assert from 'node:assert/strict';
import { test } from 'node:test';
import { textOf, written } from './written.mjs';

function page(...reads) {
  const missing = () => {
    throw new DOMException('no such file', 'NotFoundError');
  };
  const next = () => (reads.length > 1 ? reads.shift() : reads[0]);
  const dir = {
    getDirectoryHandle: async () => dir,
    async getFileHandle() {
      const text = next();
      if (text === null) missing();
      return { getFile: async () => ({ text: async () => text }) };
    },
  };
  Object.defineProperty(navigator, 'storage', {
    configurable: true,
    value: { getDirectory: async () => dir },
  });
  const within = async (_, run, arg) => {
    for (let tries = 0; tries < 6; tries += 1) {
      const found = await run(arg);
      if (found) return found;
    }
    throw new Error('Timed out\nwith details');
  };
  return { within, until: (run, arg) => within(0, run, arg), evaluate: async (run) => run() };
}

test('a file is written once it has text without zeros: SLICC’s kernel stores a longer file’s last byte before the rest', async () => {
  assert.equal(await written(page(null, '', '\0\n', '0\n'), 'home/x.done'), '0\n');
  assert.equal(await written(page('\0\0\0\n', 'one\n'), '/home/x', 1000), 'one\n');
});

test('a file that is never written says what it held last', async () => {
  await assert.rejects(written(page('\0\n'), '/home/x.done', 1000), {
    message: `/home/x.done wasn't written within 1000 ms, last saw ${JSON.stringify('\0\n')}: Timed out`,
  });
  await assert.rejects(written(page(null), 'home/x.done'), /last saw NotFoundError: no such file/);
});

test('textOf reads an absent or empty file at once and waits only for zeros', async () => {
  assert.equal(await textOf(page(null), 'home/x'), null);
  assert.equal(await textOf(page('', 'late'), 'home/x'), '');
  assert.equal(await textOf(page('\0\0', 'ok'), 'home/x'), 'ok');
});
