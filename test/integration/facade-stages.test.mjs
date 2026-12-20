import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FACADE_WAIT_MS, linkFacade, waitedFor } from '../../src/seed/facade.js';
import { CALLER_GONE } from '../../src/seed/link.js';
import { caller, clock, linkedSevens, prompt, watched, within } from './facade-sevens.mjs';

const ask = (text) => prompt({ kind: 'agent', op: 'prompt', text });

function bounded(leaders, scrub = async (text) => text) {
  const timers = clock();
  const logged = [];
  const facade = linkFacade({
    check: async () => null,
    scrub,
    leaders,
    clock: { timers, now: timers.now, warn: (line) => logged.push(line) },
  });
  return { facade, timers, logged };
}

function bound(timers) {
  assert.deepEqual(
    [...timers.pending.values()].map((item) => item.ms),
    [FACADE_WAIT_MS],
    'one bound on the facade’s answer'
  );
  assert.ok(FACADE_WAIT_MS < 60_000, 'the bound is under the slicc CLI’s minute');
}

test('a cone’s prompt that the vault doesn’t scrub within the facade’s bound is refused naming the vault, logged with only that stage and its ms, and never reaches the other SLICC', async () => {
  const sevens = await linkedSevens();
  const asked = Promise.withResolvers();
  const scrubbing = Promise.withResolvers();
  const leaders = watched(sevens.leaders);
  const { facade, timers, logged } = bounded(leaders, (text) => {
    asked.resolve(text);
    return scrubbing.promise;
  });
  const { conn, told, answered, closed } = caller(facade);
  conn.send(ask('Keep dummy-secret-4242'));
  await within(asked.promise, 'the vault scrub');
  bound(timers);
  timers.pass(FACADE_WAIT_MS);
  assert.deepEqual(await answered, { reset: waitedFor('scrub', FACADE_WAIT_MS) });
  assert.match(waitedFor('scrub', FACADE_WAIT_MS), /^ETIMEDOUT: .* 50 s for the vault to scrub/);
  assert.equal(await closed, true);
  assert.deepEqual(logged, [
    `link facade: gave up after ${FACADE_WAIT_MS} ms waiting for the vault to scrub the prompt`,
  ]);
  scrubbing.resolve('Keep fnox_proxy_1');
  await scrubbing.promise;
  assert.deepEqual(leaders.opened, []);
  assert.equal(told.length, 1);
  assert.deepEqual(sevens.owner.asked, []);
  await sevens.close();
});

test('a cone’s prompt whose stream to the other SLICC doesn’t open within the bound is refused naming that stream, and the stream never carries it', async () => {
  const sevens = await linkedSevens();
  await sevens.up();
  const leaders = watched(sevens.leaders);
  const { facade, timers, logged } = bounded(leaders);
  const { conn, told, answered } = caller(facade);
  conn.send(ask('Say hello'));
  const release = await within(sevens.peer.held.promise, 'a stream channel to the other SLICC');
  bound(timers);
  timers.pass(FACADE_WAIT_MS);
  assert.deepEqual(await answered, { reset: waitedFor('open', FACADE_WAIT_MS) });
  assert.deepEqual(logged, [
    `link facade: gave up after ${FACADE_WAIT_MS} ms waiting for a stream to the other SLICC`,
  ]);
  release();
  assert.deepEqual(await within(Promise.all(leaders.tried), 'the stream opening'), [CALLER_GONE]);
  assert.equal(told.length, 1);
  assert.deepEqual(sevens.owner.asked, []);
  await sevens.close();
});

test('a cone’s prompt that the other SLICC doesn’t answer within the bound is refused naming that answer, and the late answer is dropped and its stream reset', async () => {
  const answering = Promise.withResolvers();
  const sevens = await linkedSevens({ hold: answering.promise });
  const leaders = watched(sevens.leaders);
  const { facade, timers, logged } = bounded(leaders);
  const { conn, told, answered } = caller(facade);
  conn.send(ask('Say hello'));
  assert.equal(await within(sevens.owner.heard, 'the prompt on the other SLICC'), 'Say hello');
  bound(timers);
  timers.pass(FACADE_WAIT_MS);
  assert.deepEqual(await answered, { reset: waitedFor('answer', FACADE_WAIT_MS) });
  assert.deepEqual(logged, [
    `link facade: gave up after ${FACADE_WAIT_MS} ms waiting for the other SLICC's answer`,
  ]);
  answering.resolve();
  assert.deepEqual(await within(Promise.all(leaders.tried), 'the late answer'), ['opened']);
  assert.deepEqual(leaders.resets, ['ECONNRESET']);
  assert.equal(told.length, 1);
  assert.deepEqual(sevens.owner.asked, ['Say hello']);
  await sevens.close();
});

test('a cone’s prompt that the other SLICC answers in time leaves no bound running', async () => {
  const sevens = await linkedSevens();
  const { facade, timers, logged } = bounded(sevens.leaders);
  const { conn, answered } = caller(facade);
  conn.send(ask('Say hello'));
  assert.deepEqual(await within(answered, 'the facade’s answer'), {
    opened: { delivered: 'run' },
  });
  assert.equal(timers.pending.size, 0);
  assert.deepEqual(logged, []);
  conn.close();
  await sevens.close();
});
