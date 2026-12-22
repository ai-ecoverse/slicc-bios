import assert from 'node:assert/strict';
import { test } from 'node:test';
import { update, write } from '../../src/seed/update.js';
import { openIntegrity } from '../../src/sw/integrity.js';
import {
  ADDED,
  BASH,
  BASH_NEXT,
  BASH_NOW,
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
  pack,
  profile,
  RUNNING,
  read,
  record,
  reload,
  served,
  start,
} from './update-floors-fixture.mjs';

const WORKS = { status: 0, said: 'bash 42' };
const { [ADDED]: _, ...REPLACED } = NEXT;
const GLUE = `node_modules/${BASH}/bin/bash`;

const check = (kernel) => update(kernel, { from: FROM, record });

async function keptBack(t, now = NOW, next = REPLACED) {
  served.down = null;
  served.damaged = null;
  await profile(now);
  const kernel = await start(t, RUNNING);
  deploy(next);
  await check(kernel);
  await kernel.stop();
}

test('a reload that can’t download the bash an update kept back starts with the installed one, which works on the newer kernel; an update check that can’t download it either fails and leaves it working, and one that can completes the set', {
  timeout: 120000,
}, async (t) => {
  await keptBack(t);
  served.down = NEXT[BASH].resolved;
  assert.deepEqual((await reload()).waiting, [`node_modules/${BASH}`]);
  assert.deepEqual(await onDisk(KERNEL, BASH, PLAIN), {
    [KERNEL]: NEWER,
    [BASH]: BASH_NOW,
    [PLAIN]: '2.0.0',
  });

  const { createNodeKernel } = await newerKernel(t);
  const kernel = await start(t, NEWER, createNodeKernel);
  assert.deepEqual(await kernel.bash(), WORKS);
  await assert.rejects(check(kernel), { message: `503 ${served.down}` });
  assert.deepEqual(await kernel.bash(), WORKS);
  assert.deepEqual((await reload()).waiting, [`node_modules/${BASH}`]);

  served.down = null;
  assert.deepEqual(await check(kernel), [{ name: BASH, from: BASH_NOW, to: BASH_NEXT }]);
  assert.equal(await read(LOCKED), served.files.get('pnpm-lock.yaml'));
  assert.deepEqual(await kernel.bash(), WORKS);
  assert.equal(await check(kernel), null);
});

test('a reload still stops when what it can’t download isn’t an intact package an update kept back that the newer kernel accepts, or when the download is damaged', {
  timeout: 120000,
}, async (t) => {
  const stops = async (name, set, message = `503 ${set[name].resolved}`) => {
    const before = await onDisk(name);
    await assert.rejects(reload(), { message });
    assert.deepEqual(await onDisk(name), before);
  };

  await t.test('a new package that was never installed', async (t) => {
    await keptBack(t, NOW, NEXT);
    served.down = NEXT[ADDED].resolved;
    await stops(ADDED, NEXT);
  });

  await t.test('a kept bash with a changed file of the same size', async (t) => {
    await keptBack(t);
    const glue = await read(GLUE);
    await write(await navigator.storage.getDirectory(), GLUE, `${glue.slice(0, -1)}#`);
    served.down = NEXT[BASH].resolved;
    await stops(BASH, NEXT);
  });

  await t.test('a kept bash SLICC has seen changed', async (t) => {
    await keptBack(t);
    await (await openIntegrity()).tamper(`/${GLUE}`);
    served.down = NEXT[BASH].resolved;
    await stops(BASH, NEXT);
  });

  await t.test('a kept bash whose manifest can’t be read', async (t) => {
    await keptBack(t);
    await write(
      await navigator.storage.getDirectory(),
      `node_modules/${BASH}/package.json`,
      'not JSON'
    );
    served.down = NEXT[BASH].resolved;
    await assert.rejects(reload(), { message: `503 ${served.down}` });
    served.down = null;
    assert.equal((await reload()).downloaded, 1);
    assert.deepEqual(await onDisk(BASH), { [BASH]: BASH_NEXT });
  });

  await t.test('a kept package whose installed version the newer kernel refuses', async (t) => {
    const engines = (range) => ({ 'slicc-kernel': range });
    const old = await pack(PLAIN, { version: '0.9.0', engines: engines(`<${NEWER}`) });
    const next = await pack(PLAIN, { version: '2.9.0', engines: engines(`>=${NEWER}`) });
    const set = { ...REPLACED, [PLAIN]: next };
    await keptBack(t, { ...NOW, [PLAIN]: old }, set);
    assert.deepEqual(await onDisk(PLAIN), { [PLAIN]: '0.9.0' });
    served.down = next.resolved;
    await stops(PLAIN, set);
  });

  await t.test('a package no update kept back', async (t) => {
    await keptBack(t);
    const next = await pack(PLAIN, { version: '3.0.0' });
    const set = { ...REPLACED, [PLAIN]: next };
    deploy(set);
    served.down = next.resolved;
    await stops(PLAIN, set);
  });

  await t.test('a download that fails its integrity check', async (t) => {
    await keptBack(t);
    served.damaged = NEXT[BASH].resolved;
    await stops(BASH, NEXT, `integrity mismatch for node_modules/${BASH}`);
  });
});
