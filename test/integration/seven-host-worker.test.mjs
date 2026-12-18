import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BROWSERS, lockPin, releaseLock } from '../../src/sw/lock.js';
import { AGENT, AGENT_REFUSED } from '../../src/sw/seven-agent.js';
import {
  CATALOG,
  denied,
  files,
  good,
  installCatalog,
  LOCK,
  modified,
  NEXT_PIN,
  network,
  OTHER_LOCK,
  OTHER_PIN,
  packageLocks,
  ROUTES,
  reset,
  SCRIPT,
  SLASH_ROUTES,
  serves,
  shared,
  stale,
  start,
  UNAVAILABLE,
  worker,
} from './seven-host-worker-fixture.mjs';

test('the installed worker derives the pin from the release lock at its own URL', async () => {
  await reset();
  assert.equal(lockPin(LOCK), LOCK.packages[BROWSERS].integrity);
  const running = await start('https://seven.sliccy.ai/7/sw.js?afresh');
  assert.deepEqual(network, ['https://seven.sliccy.ai/7/packages/package-lock.json']);
  assert.equal(
    await releaseLock('https://seven.sliccy.ai/7/sw.js?afresh').pin(),
    LOCK.packages[BROWSERS].integrity
  );
  await serves(running);
  shared.responseLock = OTHER_LOCK;
  await installCatalog(good, OTHER_PIN);
  const next = await start(SCRIPT);
  assert.equal(await releaseLock(SCRIPT).pin(), OTHER_PIN);
  await serves(next);
});

test('the worker refuses a stale package with an internally valid catalog and ledger', async () => {
  await reset();
  const running = await start('https://lease-pilot.sliccy.ai/sw.js');
  await installCatalog(stale, OTHER_PIN);
  shared.responseLock = { packages: { [BROWSERS]: { integrity: NEXT_PIN } } };
  const before = network.length;
  await denied(running);
  await denied(running);
  assert.equal(
    network.length - before,
    1,
    'a repeatedly refused installed integrity reuses the fresh comparison'
  );
  assert.equal(await releaseLock('https://lease-pilot.sliccy.ai/sw.js').pin(), lockPin(LOCK));
  await installCatalog(good);
  for (const path of ROUTES) {
    assert.deepEqual(await running.request(path), { status: 403, body: `${AGENT_REFUSED}\n` });
  }
});

test('the worker refuses warm catalog read, digest and parse failures and serves again after repair', async () => {
  await reset();
  const running = await start();
  await serves(running);
  files.delete(CATALOG);
  await denied(running);
  files.set(CATALOG, good.replace('lease-pilot', 'lease-pilox'));
  await denied(running);
  await installCatalog('{invalid');
  await denied(running);
  await installCatalog(good, LOCK.packages[BROWSERS].integrity, 'unexpected source');
  await denied(running);
  await installCatalog();
  await serves(running);
});

test('agent routes with extra slashes return 403 on an excluded host', async (t) => {
  await reset();
  const running = await start('https://lease-pilot.sliccy.ai/sw.js');
  for (const path of SLASH_ROUTES) {
    await t.test(path, async () => {
      assert.deepEqual(await running.request(path), { status: 403, body: `${AGENT_REFUSED}\n` });
    });
  }
});

test('agent routes with extra slashes return 503 when policy is unavailable', async (t) => {
  await reset();
  const running = await start();
  files.delete(CATALOG);
  for (const path of SLASH_ROUTES) {
    await t.test(path, async () => {
      assert.deepEqual(await running.request(path), { status: 503, body: UNAVAILABLE });
    });
  }
});

test('a seven host serves the agent directory index', async () => {
  await reset();
  const running = await start();
  files.set(`${AGENT}index.html`, 'agent index');
  assert.deepEqual(await running.request(AGENT), { status: 200, body: 'agent index' });
});

test('steady-state agent requests use zero lockfile fetches and zero package locks, even after an offline restart', async () => {
  await reset();
  const running = await start();
  network.length = 0;
  await serves(running);
  await serves(running);
  shared.responseLock = new TypeError('offline');
  await serves(await worker());
  assert.deepEqual(network, []);
  assert.equal(packageLocks, 0);
});

test('a changed catalog file identity discards its verified SHA-256 memo', async (t) => {
  await reset();
  const running = await start();
  const digest = crypto.subtle.digest.bind(crypto.subtle);
  let hashedCatalog = 0;
  t.mock.method(crypto.subtle, 'digest', (algorithm, bytes) => {
    if (new TextDecoder().decode(bytes) === good) hashedCatalog += 1;
    return digest(algorithm, bytes);
  });
  await serves(running);
  await serves(running);
  assert.equal(hashedCatalog, 1, 'the same exact file snapshot reuses verification');
  modified.set(CATALOG, 2);
  await serves(running);
  assert.equal(hashedCatalog, 2, 'a new file identity requires a new SHA-256');
  files.set(CATALOG, good.replace('lease-pilot', 'lease-pilox'));
  await denied(running);
});
