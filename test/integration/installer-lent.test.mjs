import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LENT, PARTS } from '../../src/seed/lend.js';
import {
  ask,
  deploy,
  filesOf,
  pack,
  profile,
  put,
  read,
  release,
  root,
  start,
} from './installer-release-fixture.mjs';
import { closed, crash, hold, interrupts, reset, storage, tab, workers } from './lend-fixture.mjs';

const TIMEOUT = { timeout: 60000 };
const ENGINES = ['chrome', 'webkit'];
const TWO = 'export default "version two";\n';
const v1 = await pack('lent', '1.0.0', {
  'index.js': 'export default "one";\n',
  'old.js': 'old\n',
});
const v2 = await pack('lent', '2.0.0', { 'index.js': TWO });
const other = await pack('other', '1.0.0', { 'index.js': 'export default "other";\n' });
const FILE = 'node_modules/lent/index.js';
const seed = (version) => ({ 'os.js': `os(${version});\n`, 'site.js': 'site();\n' });
const LOG = 'var/log/slicc/integrity.log';

async function parts() {
  let dir = root;
  for (const part of PARTS.split('/')) dir = await dir.getDirectoryHandle(part);
  return Array.fromAsync(dir.keys());
}

function refuse() {
  throw new DOMException('no room left', 'QuotaExceededError');
}

async function installed(engine, ...pinned) {
  const { ledger } = await profile();
  reset(engine);
  assert.equal((await tab('packages', deploy(...pinned))).error, undefined);
  assert.equal((await tab('install', release(seed(1)))).error, undefined);
  return ledger;
}

async function whole(ledger, ...pinned) {
  for (const pkg of pinned) {
    assert.deepEqual(await filesOf(pkg), pkg.files);
    const at = `node_modules/${pkg.name}`;
    assert.equal((await ledger.source(at))?.integrity, pkg.entry.integrity);
    assert.equal(JSON.parse(await read(`var/lib/bios/${at}.json`)).integrity, pkg.entry.integrity);
  }
  assert.equal(storage.handles.size, 0, 'every file SLICC opened is closed');
}

for (const engine of ENGINES)
  test(
    `an install, an update and a repair write every file without createWritable, and a start that changes nothing writes none (${engine})`,
    TIMEOUT,
    async () => {
      const ledger = await installed(engine, v1, other);
      await whole(ledger, v1, other);
      assert.ok(storage.stores.includes(FILE) && storage.stores.includes('os/os.js'));

      storage.stores.length = 0;
      const again = await tab('packages', deploy(v1, other));
      assert.deepEqual([again.error, again.result.downloaded], [undefined, 0]);
      assert.equal((await tab('install', release(seed(1)))).error, undefined);
      assert.deepEqual(storage.stores, []);

      assert.equal((await tab('packages', deploy(v2, other))).error, undefined);
      assert.equal((await tab('install', release(seed(2)))).error, undefined);
      await whole(ledger, v2, other);
      assert.equal(await read('node_modules/lent/old.js'), null);
      assert.deepEqual(storage.stores, [
        FILE,
        'node_modules/lent/package.json',
        'var/lib/bios/node_modules/lent.json',
        'var/lib/slicc/pnpm-lock.yaml',
        'os/os.js',
      ]);

      await put(FILE, 'changed by a program');
      await ledger.tamper(`/${FILE}`);
      storage.streams.length = 0;
      const repaired = await tab('packages', deploy(v2, other));
      assert.deepEqual(repaired.result?.repaired, [`/${FILE}`], repaired.error);
      await whole(ledger, v2, other);
      assert.deepEqual(
        storage.streams.filter((path) => path !== LOG),
        []
      );
      assert.deepEqual(await parts(), []);
    }
  );

for (const [what, first, next] of [
  ['install', [], v2],
  ['update', [v1], v2],
  ['repair', [v2], v2],
])
  test(
    `when SLICC’s only tab closes in the middle of a file, the ${what} doesn’t count as done, no installed file is half-written, and the next start finishes it and clears up`,
    TIMEOUT,
    async () => {
      const before = await installed('chrome', other, ...first);
      if (what === 'repair') {
        await put(FILE, 'changed by a program');
        await before.tamper(`/${FILE}`);
      }
      const had = await read(FILE);
      interrupts(TWO, crash);
      void tab('packages', deploy(next, other));
      await closed();
      if (first.length) {
        assert.equal(await read(FILE), had);
        assert.equal((await parts()).length, 1, 'the half-written copy');
      } else assert.equal(await before.source('node_modules/lent'), undefined);
      assert.equal(await read('var/lib/slicc/pnpm-lock.yaml'), 'lock\n');

      const { ledger } = await start();
      const after = await tab('packages', deploy(next, other));
      assert.deepEqual([after.error, after.result?.downloaded], [undefined, 1]);
      await whole(ledger, next, other);
      assert.deepEqual(await parts(), []);
    }
  );

test(
  'when SLICC’s only tab closes in the middle of a package’s first receipt, there is no receipt, and the next start writes it without downloading the package again',
  TIMEOUT,
  async () => {
    await installed('chrome', other);
    const { resolved, integrity } = v1.entry;
    interrupts(JSON.stringify({ resolved, integrity }), crash);
    void tab('packages', deploy(v1, other));
    await closed();
    assert.equal(await read('var/lib/bios/node_modules/lent.json'), null);

    const { ledger } = await start();
    const after = await tab('packages', deploy(v1, other));
    assert.deepEqual([after.error, after.result?.downloaded], [undefined, 0]);
    await whole(ledger, v1, other);
    assert.deepEqual(await parts(), []);
  }
);

test(
  'a copy that another tab is writing stays, and once that tab is gone the next start clears it, also when it has nothing to write',
  TIMEOUT,
  async () => {
    const ledger = await installed('chrome', v1, other);
    await put(`${PARTS}/closing.1`, 'half');
    const closing = Promise.withResolvers();
    const closed = navigator.locks.request(`${LENT}closing`, {}, () => closing.promise);
    assert.equal((await tab('packages', deploy(v2, other))).error, undefined);
    assert.deepEqual(await parts(), ['closing.1']);
    closing.resolve();
    await closed;
    storage.stores.length = 0;
    assert.equal((await tab('packages', deploy(v2, other))).error, undefined);
    assert.deepEqual([await parts(), storage.stores], [[], []]);
    await whole(ledger, v2, other);
  }
);

test(
  'when the tab whose worker writes an update closes in the middle of a file, the installer goes on with another tab’s worker, also while the file is still locked for a moment',
  TIMEOUT,
  async () => {
    const ledger = await installed('webkit', v1, other);
    const program = {};
    interrupts(TWO, ({ worker }) => {
      worker.terminate();
      program.closed = hold(FILE).then((close) => setTimeout(close, 60));
    });
    const [one, two] = await Promise.all([
      tab('packages', deploy(v2, other)),
      tab('packages', deploy(v2, other)),
    ]);
    assert.deepEqual([one.error, two.error, two.result?.downloaded], [undefined, undefined, 0]);
    await whole(ledger, v2, other);
    assert.ok(storage.stores.includes('node_modules/lent/package.json'));
    assert.deepEqual(storage.streams, []);
  }
);

test(
  'when no tab is left that can write for it, or its worker can’t start, the installer still finishes on its own',
  TIMEOUT,
  async () => {
    const ledger = await installed('chrome', v1, other);
    interrupts(TWO, ({ worker }) => worker.terminate());
    assert.equal((await tab('packages', deploy(v2, other))).error, undefined);
    await whole(ledger, v2, other);
    assert.ok(storage.streams.includes(FILE));

    for (const broken of [{ missing: true }, { lacks: 'move' }]) {
      reset('chrome', broken);
      assert.equal((await tab('packages', deploy(v1, other))).error, undefined);
      await whole(ledger, v1, other);
      assert.ok(storage.streams.includes(FILE));
      assert.equal((await ask('packages', deploy(v2, other))).error, undefined);
    }
  }
);

for (const engine of ENGINES)
  test(
    `a file that a program holds open is named and stays as it is, and Try again replaces it once the program has closed it (${engine})`,
    TIMEOUT,
    async () => {
      const ledger = await installed(engine, v1, other);
      const close = await hold(FILE);
      const held = await tab('packages', deploy(v2, other));
      assert.equal(
        held.error,
        `A program has /${FILE} open, so SLICC can't change it yet. Close that program, then try again.`
      );
      assert.equal(await read(FILE), v1.files['index.js']);
      assert.equal((await ledger.source('node_modules/lent')).integrity, v1.entry.integrity);
      close();
      assert.equal((await tab('packages', deploy(v2, other))).error, undefined);
      await whole(ledger, v2, other);
      assert.deepEqual([storage.streams, await parts()], [[], []]);
    }
  );

for (const [what, full] of [
  ['refuses the rest', refuse],
  ['takes no more bytes', () => true],
])
  test(
    `when storage that is full ${what} of a file, a file that was there stays, no part of a new one is left, and Try again finishes`,
    TIMEOUT,
    async () => {
      for (const first of [[], [v1]]) {
        const ledger = await installed('chrome', other, ...first);
        const had = (await read(FILE)) ?? '';
        for (let write = 0; write < 2; write += 1) interrupts(TWO, full);
        const stopped = await tab('packages', deploy(v2, other));
        assert.match(stopped.error, /^no room (left|for the file)$/);
        assert.equal(await read(FILE), had);
        assert.deepEqual(await parts(), []);
        assert.equal((await tab('packages', deploy(v2, other))).error, undefined);
        await whole(ledger, v2, other);
      }
    }
  );

test(
  'an update that turns a folder of a package into a file, and back, installs it whole',
  TIMEOUT,
  async () => {
    const folder = await pack('lent', '3.0.0', { 'both/index.js': TWO });
    const flat = await pack('lent', '4.0.0', { both: TWO });
    const ledger = await installed('chrome', folder);
    for (const next of [flat, folder]) {
      assert.equal((await tab('packages', deploy(next))).error, undefined);
      await whole(ledger, next);
    }
    assert.deepEqual([storage.streams, await parts()], [[], []]);
  }
);

test('two tabs that install the same files at once both finish', TIMEOUT, async () => {
  for (const engine of ENGINES) {
    const ledger = await installed(engine, other);
    const files = seed(2);
    const both = await Promise.all([1, 2].map(() => tab('install', release(files))));
    assert.deepEqual(
      both.map(({ error }) => error),
      [undefined, undefined]
    );
    assert.equal(await read('os/os.js'), files['os.js']);
    await whole(ledger, other);
    assert.ok(workers.every(({ stopped }) => stopped));
  }
});
