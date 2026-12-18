import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { mock, test } from 'node:test';
import { indexedDB } from 'fake-indexeddb';
import { BODY_IDLE_MS, PNPM_IDLE, STUCK_MS } from '../../src/seed/limits.js';
import { LIMIT as RUNTIMES } from '../../src/seed/runtime-project.js';
import { idleLimit } from '../../src/seed/tools.js';
import { pickTransport } from '../../src/seed/transport.js';
import { STALL } from '../../src/seed/update.js';
import { seedFiles } from './seed.mjs';

test('seven ships a 180 s pnpm idle limit, a 120 s response body idle limit and a 120 s stuck installer limit in limits.js, which the BIOS installs, and the BIOS update, tools rounds and runtime projects all use the pnpm one', async () => {
  assert.deepEqual(
    { PNPM_IDLE, BODY_IDLE_MS, STUCK_MS },
    {
      PNPM_IDLE: 180,
      BODY_IDLE_MS: 120000,
      STUCK_MS: 120000,
    }
  );
  assert.deepEqual([STALL, idleLimit(), RUNTIMES], [180, 180, 180]);
  assert.ok((await seedFiles()).includes('limits.js'));
  const bios = await readFile(new URL('../../src/bios.js', import.meta.url), 'utf8');
  assert.match(bios, /^import \{ STUCK_MS as STUCK \} from '\.\/seed\/limits\.js';$/m);
  assert.doesNotMatch(bios, /const STUCK =/);
});

test("the page fetch cuts a response body at limits.js's 120 s of silence, not before", async (t) => {
  const old = { indexedDB: globalThis.indexedDB, fetch: globalThis.fetch };
  t.after(() => {
    Object.assign(globalThis, old);
    mock.timers.reset();
  });
  globalThis.indexedDB = indexedDB;
  let say;
  globalThis.fetch = async () =>
    new Response(
      new ReadableStream({
        start(controller) {
          say = (text) => controller.enqueue(new TextEncoder().encode(text));
        },
      })
    );
  const { kind, transport } = await pickTransport();
  assert.equal(kind, 'page');
  mock.timers.enable({ apis: ['setTimeout'] });
  const response = await transport.fetch({
    url: 'https://quiet.example.test/',
    method: 'GET',
    headers: [],
    signal: new AbortController().signal,
  });
  const body = response.body[Symbol.asyncIterator]();
  const first = body.next();
  mock.timers.tick(BODY_IDLE_MS - 1);
  say('late\n');
  assert.equal(new TextDecoder().decode((await first).value), 'late\n');
  const silent = body.next();
  mock.timers.tick(BODY_IDLE_MS);
  const failed = await Promise.race([
    silent.then(
      () => 'a chunk',
      (error) => error
    ),
    new Promise((resolve) => setImmediate(() => resolve('still reading'))),
  ]);
  assert.equal(failed.code, 'ETIMEDOUT', String(failed));
});
