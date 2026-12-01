import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';

const gate = new URL('../../src/seed/lease-build.js', import.meta.url).href;
registerHooks({
  load(url, ctx, next) {
    return url === gate
      ? {
          format: 'module',
          source: 'export const LEASE_PRODUCT_VERSION = 0;\n',
          shortCircuit: true,
        }
      : next(url, ctx);
  },
});
const { bootLeaseJob, createLeaseJob } = await import('../../src/seed/lease-job.js');
const { leaseFollowers } = await import('../../src/seed/lease-peer.js');
const { holderKey, openLease } = await import('../../src/seed/lease-wire.js');
const { createLeaseTray } = await import('../../src/seed/tray.js');

const fixture = {
  origin: 'https://tray.example',
  broker: '0'.repeat(64),
  certificate: {},
  job: {},
  CDP_LEASE_VERSION: 1,
  LEASE_PRODUCT_VERSION: 1,
  createKernel: assert.fail,
  makePeer: assert.fail,
  fetch: assert.fail,
};
const disabled = { reason: 'E_UNSUPPORTED', message: 'Browser leases are disabled in this build.' };

test('a build with the gate at 0 disables the job constructor even with a caller-supplied version', async () => {
  await assert.rejects(createLeaseJob('job', fixture), disabled);
});
test('a build with the gate at 0 refuses the tray constructor before signaling', () => {
  assert.throws(
    () =>
      createLeaseTray({
        ...fixture,
        get origin() {
          return assert.fail('disabled constructor read its hub config');
        },
      }),
    disabled
  );
});
test('a build with the gate at 0 generates no holder key', async () => {
  await assert.rejects(holderKey(), disabled);
});
test('a build with the gate at 0 refuses the stream opener before touching session or key', async () => {
  await assert.rejects(
    openLease({ open: assert.fail }, { proof: assert.fail }, {}, new AbortController().signal),
    disabled
  );
});
test('a build with the gate at 0 refuses the follower constructor before a peer can be started', () => {
  assert.throws(() => leaseFollowers(fixture), disabled);
});
test('a build with the gate at 0 refuses the boot path before reading its config', async () => {
  await assert.rejects(
    bootLeaseJob(fixture, {
      get origin() {
        return assert.fail('disabled boot read the tray hub');
      },
    }),
    disabled
  );
});
