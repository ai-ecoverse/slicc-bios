import assert from 'node:assert/strict';
import { mock, test } from 'node:test';

let clock = Date.now();
mock.timers.enable({ apis: ['setInterval', 'setTimeout'] });
mock.method(Date, 'now', () => clock);

const { ask, read } = await import('./installer-release-fixture.mjs');
const { empty, gated, LIMIT, names, seed, whole } = await import('./installer-several-fixture.mjs');

const TIMEOUT = { timeout: 60000 };
const COUNT = 30;
const FILES = seed(COUNT, 1);
const STALLED = 'file-5.js';

async function passes(ms) {
  for (let passed = 0; passed < ms; passed += 1000) {
    clock += 1000;
    mock.timers.tick(1000);
    for (let turns = 0; turns < 5; turns += 1) await new Promise(setImmediate);
  }
}

async function until(what, check) {
  for (let turns = 0; turns < 20000; turns += 1) {
    if (await check()) return;
    await new Promise(setImmediate);
  }
  assert.fail(`${what}: not after 20000 turns`);
}

async function oneStalls(t) {
  const ledger = await empty();
  const server = gated(t, FILES);
  const installing = ask('install', server.args);
  const early = names(COUNT).slice(0, 5);
  const ahead = names(COUNT).slice(6, 5 + LIMIT);
  await until('the first downloads', () => server.under.size === LIMIT);
  for (const name of early) server.answer(name);
  await until('the last of them', () => server.under.has(ahead.at(-1)));
  for (const name of ahead) server.answer(name);
  for (const name of early)
    await until(`${name} installed`, async () => (await read(`os/${name}`)) === FILES[name]);
  assert.deepEqual([...server.under.keys()], [STALLED]);
  await passes(29000);
  assert.deepEqual(server.stopped, []);
  await passes(2000);
  assert.deepEqual([server.stopped, [...server.under.keys()]], [[STALLED], [STALLED]]);
  return { ledger, server, installing };
}

test(
  'a download that stalls among others is tried a second time, and then the step fails with its address',
  TIMEOUT,
  async (t) => {
    const { ledger, server, installing } = await oneStalls(t);
    await passes(31000);
    const { error } = await installing;
    assert.equal(error, `stalled: ${new URL(STALLED, server.args.from)}`);
    assert.deepEqual(server.asked, [...names(5 + LIMIT), STALLED]);
    assert.equal(await read(`os/${STALLED}`), null);
    assert.equal(await ledger.source('os'), undefined);
  }
);

test('a download that stalls among others and then arrives is installed', TIMEOUT, async (t) => {
  const { ledger, server, installing } = await oneStalls(t);
  const rest = names(COUNT).slice(5 + LIMIT);
  server.answer(STALLED);
  for (const name of rest) {
    await until(`${name} asked for`, () => server.under.has(name));
    server.answer(name);
  }
  assert.equal((await installing).error, undefined);
  await whole(ledger, FILES);
});
