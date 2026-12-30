import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PARTS } from '../../src/seed/lend.js';
import { eventually } from './bios.mjs';
import { ask, read, release, root, start } from './installer-release-fixture.mjs';
import {
  empty,
  gated,
  LIMIT,
  names,
  records,
  seed,
  sha256,
  whole,
} from './installer-several-fixture.mjs';
import { closed, crash, endInstaller, interrupts, storage, tab } from './lend-fixture.mjs';

const TIMEOUT = { timeout: 60000 };
const COUNT = 30;
const ONE = seed(COUNT, 1);
const TWO = seed(COUNT, 2);

const underWay = (server, count) =>
  eventually(() => assert.equal(server.under.size, count, 'downloads under way'));

async function parts() {
  let dir = root;
  for (const part of PARTS.split('/')) dir = await dir.getDirectoryHandle(part);
  return Array.fromAsync(dir.keys());
}

async function oneOrTwo() {
  for (const name of names(COUNT)) {
    const text = await read(`os/${name}`);
    assert.ok([ONE[name], TWO[name]].includes(text), `${name} is whole, not ${text}`);
  }
}

test(
  'SLICC’s files are downloaded several at once, never more than the limit, and recorded in the order of the list whichever comes first',
  TIMEOUT,
  async (t) => {
    const ledger = await empty();
    const recorded = records(t);
    const server = gated(t, ONE);
    const installing = tab('install', server.args);
    for (let from = 0; from < COUNT; from += LIMIT) {
      const together = names(COUNT).slice(from, from + LIMIT);
      await underWay(server, together.length);
      for (const name of together.toReversed()) server.answer(name);
    }
    const { error, result } = await installing;
    assert.equal(error, undefined);
    assert.equal(server.most, LIMIT);
    assert.equal(result.files, COUNT);
    assert.equal(result.bytes, Object.values(ONE).join('').length);
    assert.deepEqual(
      recorded,
      names(COUNT).map((name) => `/os/${name}`)
    );
    await whole(ledger, ONE);

    t.mock.restoreAll();
    storage.stores.length = 0;
    const next = { ...ONE, 'file-7.js': TWO['file-7.js'] };
    assert.equal((await tab('install', release(next))).error, undefined);
    assert.deepEqual(storage.stores, ['os/file-7.js']);
    await whole(ledger, next);
  }
);

test(
  'when one download fails, the others are stopped, a file that is being written is finished first, nothing else is written, and the next start finishes',
  TIMEOUT,
  async (t) => {
    const ledger = await empty();
    assert.equal((await ask('install', release(ONE))).error, undefined);
    storage.streams.length = 0;
    const server = gated(t, TWO);
    const half = Promise.withResolvers();
    const goOn = Promise.withResolvers();
    interrupts(TWO['file-1.js'], () => {
      half.resolve();
      return goOn.promise;
    });
    let ended = false;
    const installing = ask('install', server.args).finally(() => {
      ended = true;
    });
    await underWay(server, LIMIT);
    for (const name of ['file-2.js', 'file-1.js', 'file-0.js']) server.answer(name);
    await half.promise;
    await underWay(server, LIMIT - 1);
    server.answer('file-5.js', 'gone', 404);
    await eventually(() => assert.equal(server.stopped.length, LIMIT - 2, 'downloads stopped'));
    assert.equal(ended, false, 'the step waits for the file that is being written');
    goOn.resolve();
    const { error } = await installing;
    assert.equal(error, `404 ${new URL('file-5.js', server.args.from)}`);
    assert.deepEqual(server.asked, names(LIMIT + 2));
    assert.deepEqual(storage.streams, ['os/file-0.js', 'os/file-1.js']);
    await oneOrTwo();
    await whole(ledger, { 'file-5.js': ONE['file-5.js'] });

    t.mock.restoreAll();
    assert.equal((await ask('install', release(TWO))).error, undefined);
    await whole(ledger, TWO);
  }
);

test(
  'when SLICC’s only tab closes with several files under way, the update doesn’t count as done, none is half-written, and the next start finishes them',
  TIMEOUT,
  async (t) => {
    const before = await empty();
    assert.equal((await tab('install', release(ONE))).error, undefined);
    const server = gated(t, TWO);
    void tab('install', server.args);
    await underWay(server, LIMIT);
    interrupts(TWO['file-2.js'], crash);
    for (const name of ['file-9.js', 'file-2.js', 'file-1.js', 'file-0.js']) server.answer(name);
    await closed();
    await oneOrTwo();
    assert.equal(await read('os/file-1.js'), TWO['file-1.js']);
    assert.equal(await read('os/file-2.js'), ONE['file-2.js']);
    assert.equal((await before.lookup('/os/file-1.js')).sha256, await sha256(ONE['file-1.js']));

    server.end();
    t.mock.restoreAll();
    await start();
    assert.equal((await tab('install', release(TWO))).error, undefined);
    await whole(before, TWO);
    assert.deepEqual(await parts(), []);
  }
);

test(
  'when the installer stops with several files under way, it is started again and finishes them',
  TIMEOUT,
  async () => {
    for (const engine of ['chrome', 'webkit']) {
      const ledger = await empty(engine);
      assert.equal((await tab('install', release(ONE))).error, undefined);
      interrupts(TWO['file-4.js'], () => endInstaller());
      assert.equal((await tab('install', release(TWO))).error, undefined);
      await whole(ledger, TWO);
      assert.deepEqual(storage.streams, []);
    }
  }
);
