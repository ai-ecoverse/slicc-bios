import assert from 'node:assert/strict';
import { run, shows } from './bios.mjs';

export const FILE = '/root/held.txt';

const REFUSED = 'NoModificationAllowedError';

const inStorage = (page, op, path) =>
  page.evaluate(
    async (op, path) => {
      const names = path.split('/').filter(Boolean);
      const name = names.pop();
      let dir = await navigator.storage.getDirectory();
      for (const part of names) dir = await dir.getDirectoryHandle(part);
      const handle = await dir.getFileHandle(name);
      if (op === 'read') return (await handle.getFile()).text();
      return handle.createWritable().then(
        (writable) => writable.abort().then(() => 'allowed'),
        (error) => error.name
      );
    },
    op,
    path
  );

export const read = (page, path) => inStorage(page, 'read', path);

export async function held(page, path) {
  assert.equal(await inStorage(page, 'write', path), REFUSED, `the kernel doesn't hold ${path}`);
}

export async function says(page, command, word) {
  await run(page, `${command} echo ${word}-$((40 + 2))`);
  await shows(page, `${word}-42`);
}

export async function writing(page, word) {
  await says(page, `exec 3>>~/held.txt && echo ${word} >&3 && cat ~/held.txt &&`, `${word}-open`);
  await held(page, FILE);
}
