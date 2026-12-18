import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { BROWSERS, lockKey, lockPin, releaseLock } from '../../src/sw/lock.js';
import { MCP_CALLBACK } from '../../src/sw/seven-agent.js';
import {
  CATALOG,
  cache,
  denied,
  entries,
  files,
  good,
  hash,
  installCatalog,
  LOCK,
  NEXT_PIN,
  network,
  OTHER_LOCK,
  OTHER_PIN,
  packageLocks,
  pointer,
  reset,
  SCRIPT,
  serves,
  shared,
  start,
  worker,
} from './seven-host-worker-fixture.mjs';

const hashInCallOrder = (t) =>
  t.mock.method(crypto.subtle, 'digest', async (algorithm, bytes) => {
    assert.equal(algorithm, 'SHA-256');
    const view = ArrayBuffer.isView(bytes) ? bytes : new Uint8Array(bytes);
    return Uint8Array.from(createHash('sha256').update(view).digest()).buffer;
  });

const savePointer = (name, value, script = SCRIPT) =>
  cache.put(lockKey(script, name), Response.json(value));

test('two package bumps serve before and after installation and advance only on a matching catalog', async (t) => {
  hashInCallOrder(t);
  await reset();
  const running = await start();
  const active = await pointer('active');
  const original = LOCK.packages[BROWSERS].integrity;
  const last = () => releaseLock(SCRIPT).pin();
  for (const [before, pin] of [
    [original, OTHER_PIN],
    [OTHER_PIN, NEXT_PIN],
  ]) {
    shared.responseLock = { packages: { [BROWSERS]: { integrity: pin } } };
    await serves(running);
    assert.equal(await last(), before, 'the fresh lock alone cannot advance the pin');
    await installCatalog(good, pin);
    files.set(CATALOG, good.replace('lease-pilot', 'lease-pilox'));
    await denied(running);
    assert.equal(await last(), before, 'a failed catalog digest cannot advance the pin');
    files.set(CATALOG, good);
    const fetches = network.length;
    const locks = packageLocks;
    await Promise.all([serves(running), serves(running), serves(running)]);
    assert.equal(
      network.length - fetches,
      1,
      'concurrent requests share one fresh read for the installed package'
    );
    assert.equal(packageLocks - locks, 1, 'concurrent requests share one package lock');
    assert.equal(await last(), pin);
    assert.deepEqual(await pointer('active'), active);
  }
  shared.responseLock = new Response('', { status: 503 });
  await serves(await worker());
  const key = lockKey(SCRIPT, `validated-${active.id}`);
  const saved = await cache.match(key);
  shared.responseLock = { packages: { [BROWSERS]: { integrity: NEXT_PIN } } };
  await cache.put(key, Response.json({ ...(await saved.clone().json()), pin: OTHER_PIN }));
  await denied(await worker());
  await cache.put(key, new Response('{invalid'));
  await denied(await worker());
  await cache.put(key, saved);
  await serves(await worker());
});

test('an installed package recovers on the next request after a transient lock failure', async (t) => {
  let now = 1_000_000;
  t.mock.method(Date, 'now', () => now);
  const failures = [
    new TypeError('offline'),
    new DOMException('lockfile request timed out', 'TimeoutError'),
    LOCK,
  ];
  for (const failure of failures) {
    await reset();
    const running = await start();
    await installCatalog(good, OTHER_PIN);
    shared.responseLock = failure;
    network.length = 0;

    await Promise.all([denied(running), denied(running)]);
    assert.equal(network.length, 1, 'one read is in flight after the install');
    assert.equal(await releaseLock(SCRIPT).pin(), lockPin(LOCK));
    shared.responseLock = OTHER_LOCK;
    now += 29_999;
    await denied(running);
    assert.equal(network.length, 1, '30-second backoff prevents a read');

    now += 1;
    await Promise.all([serves(running), serves(running), serves(running)]);
    assert.equal(network.length, 2, 'the next request retries once, across concurrent callers');
    assert.equal(await releaseLock(SCRIPT).pin(), OTHER_PIN);
    now += 120_000;
    shared.responseLock = new TypeError('offline again');
    await serves(running);
    assert.equal(network.length, 2, 'the promoted pin serves without another lockfile read');
  }
});

test('persistent lock mismatch stays refused and retries once per capped window', async (t) => {
  let now = 1_000_000;
  t.mock.method(Date, 'now', () => now);
  await reset();
  const running = await start();
  await installCatalog(good, OTHER_PIN);
  shared.responseLock = { packages: { [BROWSERS]: { integrity: NEXT_PIN } } };
  network.length = 0;
  await denied(running);
  let reads = 1;
  for (const window of [30_000, 120_000, 120_000, 120_000]) {
    now += window - 1;
    await Promise.all([denied(running), denied(running)]);
    assert.equal(network.length, reads);
    now += 1;
    await Promise.all([denied(running), denied(running)]);
    assert.equal(network.length, ++reads);
    assert.equal(await releaseLock(SCRIPT).pin(), lockPin(LOCK), 'a mismatch never promotes');
  }
  await installCatalog(good, NEXT_PIN);
  await Promise.all([serves(running), serves(running)]);
  assert.equal(network.length, reads + 1, 'a different installed integrity resets the backoff');
  assert.equal(await releaseLock(SCRIPT).pin(), NEXT_PIN);
});

test('an agent request waits for the package writer before verifying newly installed bytes', async (t) => {
  await reset();
  const running = await start();
  const waiting = Promise.withResolvers();
  const written = Promise.withResolvers();
  files.set(CATALOG, good.replace('lease-pilot', 'lease-pilox'));
  t.mock.method(navigator.locks, 'request', async (name, { mode }, read) => {
    if (name === 'slicc-storage-writers') return read();
    assert.equal(name, 'slicc-packages');
    assert.equal(mode, 'shared');
    waiting.resolve();
    await written.promise;
    return read();
  });
  const reply = running.request(MCP_CALLBACK);
  try {
    const waited = await Promise.race([waiting.promise.then(() => true), reply.then(() => false)]);
    assert.equal(waited, true, 'an unverified catalog enters the slow path');
    shared.responseLock = OTHER_LOCK;
    await installCatalog(good, OTHER_PIN);
  } finally {
    written.resolve();
  }
  assert.deepEqual(await reply, { status: 200, body: 'agent callback' });
});

test('a waiting worker stages its own copy and only the active pointer serves requests', async () => {
  await reset();
  const first = await start();
  const previous = await pointer('active');
  shared.responseLock = OTHER_LOCK;
  await (await worker()).install();
  const next = await pointer('staged');
  assert.notEqual(next.id, previous.id);
  assert.deepEqual(await pointer('active'), previous);
  await serves(first);
  await serves(await worker());
});

test('a failed worker install stores no unvalidated pin and keeps the active copy and pointer', async () => {
  await reset();
  await start();
  const previous = await pointer('active');
  const keys = [...entries.keys()];
  for (const broken of [
    new TypeError('offline'),
    new Response('', { status: 404 }),
    new Response('{invalid'),
    {},
    { packages: { [BROWSERS]: { integrity: 'wrong' } } },
  ]) {
    shared.responseLock = broken;
    const next = await worker();
    await assert.rejects(next.install());
    assert.deepEqual(next.changes, []);
    assert.deepEqual([...entries.keys()], keys);
    assert.deepEqual(await pointer('active'), previous);
    await serves(await worker());
  }
});

test('after a waiting worker restarts it activates only its freshly staged copy', async () => {
  await reset();
  await start();
  const previous = await pointer('active');
  shared.responseLock = OTHER_LOCK;
  await (await worker()).install();
  const staged = await pointer('staged');
  const next = await worker();
  shared.responseLock = new TypeError('offline');
  await next.activate();
  assert.deepEqual(next.changes, ['claim']);
  assert.deepEqual(await pointer('active'), staged);
  assert.equal(await cache.match(lockKey(SCRIPT, previous.id)), undefined);
  await installCatalog(good, OTHER_PIN);
  await serves(next);
  await serves(await worker());
});

test('activation revalidates the staged copy and preserves the old active pointer on failure', async () => {
  await reset();
  await start();
  const previous = await pointer('active');
  await (await worker()).install();
  const staged = await pointer('staged');
  await cache.put(lockKey(SCRIPT, staged.id), Response.json({ invalid: true }));
  const next = await worker();
  await assert.rejects(next.activate());
  assert.deepEqual(next.changes, []);
  assert.deepEqual(await pointer('active'), previous);
  assert.ok(await cache.match(lockKey(SCRIPT, previous.id)));
  await denied(await worker());
});

test('activation rejects both an abandoned staged ID and a previously activated ID', async () => {
  await reset();
  await start();
  const previous = await pointer('active');
  await (await worker()).install();
  const abandoned = await pointer('staged');
  const next = await worker();
  await next.install();
  assert.notEqual((await pointer('staged')).id, abandoned.id);
  await savePointer('staged', abandoned);
  await assert.rejects(next.activate());
  assert.deepEqual(await pointer('active'), previous);
  await savePointer('staged', previous);
  await assert.rejects((await worker()).activate());
  assert.deepEqual(await pointer('active'), previous);
});

test('a new release cannot use an old release’s lock after a failed install', async () => {
  await reset();
  await start();
  const previous = await pointer('active');
  const script = `${SCRIPT}?afresh`;
  const next = await worker(script);
  shared.responseLock = new TypeError('offline');
  await assert.rejects(next.install());
  await savePointer('active', previous, script);
  await cache.put(lockKey(script, previous.id), await cache.match(lockKey(SCRIPT, previous.id)));
  await denied(await worker(script));
  await serves(await worker());
});

test('tampered, malformed, missing and foreign lock copies return a fixed 503 without hashes', async () => {
  await reset();
  await start();
  const running = await worker();
  await serves(running);
  const previous = await pointer('active');
  await cache.delete(lockKey(SCRIPT, 'active'));
  await denied(running);
  await savePointer('active', previous);
  await serves(running);
  const key = lockKey(SCRIPT, previous.id);
  const original = await cache.match(key);
  await cache.delete(key);
  await denied(running);
  await cache.put(key, original);
  await savePointer('active', { ...previous, id: crypto.randomUUID() });
  await denied(running);
  await savePointer('active', previous);
  for (const malformed of [
    JSON.stringify({ id: previous.id, script: SCRIPT, pin: OTHER_PIN }),
    JSON.stringify({ id: previous.id, script: SCRIPT }),
    JSON.stringify({ id: previous.id, script: SCRIPT, pin: ['invalid'] }),
    '{invalid',
  ]) {
    await cache.put(key, new Response(malformed));
    await denied(running);
  }
  for (const malformed of [
    JSON.stringify({ id: previous.id, script: SCRIPT }),
    JSON.stringify({ id: previous.id, script: SCRIPT, pin: ['invalid'] }),
    '{invalid',
  ]) {
    await cache.put(key, new Response(malformed));
    await savePointer('active', { ...previous, digest: hash(malformed) });
    await denied(running);
  }
  await savePointer('active', { ...previous, digest: 'unknown' });
  await denied(running);
  await cache.put(key, original);
  await savePointer('active', { ...previous, digest: '0'.repeat(64) });
  await denied(running);
  const invalidId = 'not-a-uuid';
  const invalidCopy = JSON.stringify({ id: invalidId, script: SCRIPT, pin: lockPin(LOCK) });
  await cache.put(lockKey(SCRIPT, invalidId), new Response(invalidCopy));
  await savePointer('active', { id: invalidId, digest: hash(invalidCopy) });
  await denied(running);
  await savePointer('active', previous);
  const adopted = await start();
  const active = await pointer('active');
  await savePointer('active', previous);
  await denied(adopted);
  await savePointer('active', active);
  await serves(adopted);
});
