import assert from 'node:assert/strict';
import { test } from 'node:test';
import { update } from '../../src/seed/update.js';
import { createUpdates } from '../../src/seed/updates.js';
import {
  ADDED,
  BASH,
  BASH_NEXT,
  BASH_NOW,
  bios,
  deploy,
  FROM,
  KERNEL,
  LOCKED,
  NEWER,
  NEXT,
  NOW,
  newerKernel,
  onDisk,
  PLAIN,
  profile,
  RETIRED,
  RUNNING,
  read,
  record,
  secondTab,
  served,
  start,
} from './update-floors-fixture.mjs';

const WORKS = { status: 0, said: 'bash 42' };
const ALL = [KERNEL, BASH, PLAIN, ADDED, RETIRED];
const HELD = {
  [KERNEL]: NEWER,
  [BASH]: BASH_NOW,
  [PLAIN]: '2.0.0',
  [ADDED]: null,
  [RETIRED]: '1.0.0',
};
const COMPLETE = { ...HELD, [BASH]: BASH_NEXT, [ADDED]: '1.0.0', [RETIRED]: null };
const LATER = { name: BASH, from: BASH_NOW, to: BASH_NEXT };
const NEW = { name: ADDED, from: null, to: '1.0.0' };
const CHANGED = [
  { name: KERNEL, from: RUNNING, to: NEWER },
  { name: PLAIN, from: '1.0.0', to: '2.0.0' },
];

const check = (kernel, options = {}) => {
  served.asked.length = 0;
  return update(kernel, { from: FROM, record, ...options });
};
const tarballs = () => served.asked.filter((url) => url.endsWith('.tgz'));

test('an update in place whose bash needs a newer kernel than the running one installs the rest, removes nothing and keeps the installed bash working; a reload completes the set, and the newer kernel runs the new bash', {
  timeout: 120000,
}, async (t) => {
  await profile(NOW);
  const kernel = await start(t, RUNNING);
  assert.deepEqual(await kernel.bash(), WORKS);

  deploy(NEXT);
  const updates = createUpdates({ ready: true });
  const found = await check(kernel, { report: updates.track('bios') });
  assert.deepEqual(await kernel.bash(), WORKS);
  assert.deepEqual(await onDisk(...ALL), HELD);
  assert.deepEqual(found, [...CHANGED, LATER, NEW]);
  assert.equal(updates.get('bios').state, 'checking');

  assert.equal(await check(kernel), null);
  assert.deepEqual(tarballs(), []);
  assert.deepEqual(await kernel.bash(), WORKS);

  await kernel.stop();
  served.asked.length = 0;
  assert.equal((await bios()).downloaded, 2);
  assert.deepEqual(tarballs().sort(), [NEXT[ADDED].resolved, NEXT[BASH].resolved].sort());
  assert.deepEqual(await onDisk(...ALL), COMPLETE);
  assert.equal(await read(LOCKED), served.files.get('pnpm-lock.yaml'));
  const { createNodeKernel } = await newerKernel(t);
  const after = await start(t, NEWER, createNodeKernel);
  assert.deepEqual(await after.bash(), WORKS);
  assert.equal(await check(after), null);
});

test('a second tab’s BIOS keeps the bash the running kernel needs, the running tab then offers Reload for it, and a tab that takes over with the newer kernel completes the set in place', {
  timeout: 120000,
}, async (t) => {
  await profile(NOW);
  const kernel = await start(t, RUNNING);
  deploy(NEXT);
  assert.deepEqual((await secondTab()).waiting, [`node_modules/${BASH}`]);
  assert.deepEqual(await onDisk(...ALL), { ...HELD, [ADDED]: '1.0.0' });
  assert.deepEqual(await kernel.bash(), WORKS);
  assert.deepEqual(await check(kernel), [LATER]);
  assert.equal(await check(kernel), null);

  await kernel.stop();
  const { createNodeKernel } = await newerKernel(t);
  const next = await start(t, NEWER, createNodeKernel);
  assert.deepEqual(await next.bash(), WORKS);
  assert.deepEqual(await check(next), [LATER]);
  assert.deepEqual(await onDisk(...ALL), COMPLETE);
  assert.deepEqual(await next.bash(), WORKS);
});

test('an update that keeps bash and stops halfway leaves bash working, and Retry installs the rest', {
  timeout: 120000,
}, async (t) => {
  await profile(NOW);
  const kernel = await start(t, RUNNING);
  deploy(NEXT);
  served.down = NEXT[PLAIN].resolved;
  await assert.rejects(check(kernel), { message: `503 ${served.down}` });
  served.down = null;
  assert.deepEqual(await kernel.bash(), WORKS);
  assert.deepEqual(await check(kernel), [...CHANGED, LATER, NEW]);
  assert.deepEqual(await onDisk(...ALL), HELD);
  assert.deepEqual(await kernel.bash(), WORKS);
});

test('an update whose kernel requirements the running kernel meets installs every package in place', {
  timeout: 120000,
}, async (t) => {
  await profile(NOW);
  const kernel = await start(t, RUNNING);
  const { [RETIRED]: _, ...rest } = NOW;
  deploy({ ...rest, [KERNEL]: NEXT[KERNEL], [PLAIN]: NEXT[PLAIN] });
  assert.deepEqual(await check(kernel), CHANGED);
  assert.deepEqual(await onDisk(...ALL), {
    ...COMPLETE,
    [BASH]: BASH_NOW,
    [ADDED]: null,
  });
  assert.equal(await read(LOCKED), served.files.get('pnpm-lock.yaml'));
  assert.equal(await check(kernel), null);
});
