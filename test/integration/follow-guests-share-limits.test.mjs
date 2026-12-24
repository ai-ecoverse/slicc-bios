import assert from 'node:assert/strict';
import { test } from 'node:test';
import { script } from './follow-guests-fixture.mjs';
import { guestDoes, homeOf, press } from './guest-files-fixture.mjs';
import {
  copyIs,
  copyOf,
  inHome,
  picks,
  preview,
  sends,
  snapshot,
  startShare,
  takesBack,
} from './guest-share-fixture.mjs';

const BIG = '/home/cone/big';
const MANY = '/home/cone/many';
const FILES = 150;
const CHANGED = 30;
const MAKE_BIG = [
  `umask 077; mkdir -p ${BIG}`,
  `for i in $(seq 11); do head -c 10000000 /dev/zero > ${BIG}/$i.bin; done`,
].join('\n');
const MAKE_MANY = [
  `umask 077; mkdir -p ${MANY}`,
  `text=$(printf 'a%.0s' {1..1000}); for i in {100..${99 + FILES}}; do printf %s "$text" > ${MANY}/$i.txt; done`,
].join('\n');

script(
  'Change what is there',
  'guest-overwrite',
  `cd ~/many && text=$(printf 'b%.0s' {1..1000}) && for i in $(ls | head -n ${CHANGED}); do printf %s "$text" > $i; done; ls | wc -l`,
  'Done changing.'
);

function littleRoom() {
  window.sliccCutoverKernel = (create) => async (options) => {
    const kernel = await create(options);
    const { users } = kernel;
    const [quota, setQuota] = [users.quota.bind(users), users.setQuota.bind(users)];
    let limited = false;
    users.setQuota = async (user, bytes) => {
      await setQuota(user, bytes);
      const { used } = await quota(user);
      await setQuota(user, used + 120000);
      limited = true;
    };
    users.quota = async (user) => {
      if (limited) throw Object.assign(new Error('EBUSY: not counted in time'), { code: 'EBUSY' });
      return quota(user);
    };
    return kernel;
  };
  window.sliccCutoverKernel.protocol = 'slicc7-cutover-v0';
}

function littleSpace() {
  const { storage } = navigator;
  if (!storage) return;
  const estimate = storage.estimate.bind(storage);
  storage.estimate = async () => {
    const { usage } = await estimate();
    return { usage, quota: usage + 300 * 1024 * 1024 };
  };
}

test('a folder that doesn’t fit into a guest’s storage is refused before anything is copied', {
  timeout: 20 * 60 * 1000,
}, async (t) => {
  const { guest, owner } = await startShare(t, { make: MAKE_BIG, init: littleSpace });
  const big = await snapshot(owner, BIG);

  assert.equal((await picks(owner, BIG)).count, 11);
  await press(owner, '[data-action="share-send"]');
  await owner.within(60000, () => !!window.deep('slicc-guest-share', '[data-error="send"]'));
  const { error } = await preview(owner);
  assert.match(error, /^This needs 105 MB, and this guest's storage has room for \d+ MB\. /);
  const home = await homeOf(owner);
  assert.ok(!(await inHome(owner, home)).some((name) => ['big', '.slicc-copying'].includes(name)));
  assert.equal(await copyOf(owner, BIG), null);
  assert.deepEqual(await snapshot(owner, BIG), big);
  for (const page of [owner, guest]) assert.deepEqual(page.errors, []);
});

test('a copy that fills up a guest’s storage says so, and the owner can take it back with the guest’s changes', {
  timeout: 20 * 60 * 1000,
}, async (t) => {
  const pair = await startShare(t, { make: MAKE_MANY, init: littleRoom });
  const { guest, owner } = pair;
  const many = await snapshot(owner, MANY);

  assert.equal((await picks(owner, MANY)).count, FILES);
  await sends(owner);
  const { note } = await copyIs(owner, MANY, 'failed');
  assert.match(note, /^This guest's storage is full, so copying stopped: /);
  const home = await homeOf(owner);
  assert.ok(!(await inHome(owner, home)).includes('.slicc-copying'));
  assert.deepEqual(await snapshot(owner, MANY), many);

  await guestDoes(pair, 'Change what is there', 'Done changing.');
  await takesBack(owner);
  await owner
    .within(
      120000,
      (path, count) =>
        document
          .querySelector('slicc-app')
          .model.guestFolders.list()
          .find((folder) => folder.path === path && folder.state === 'kept')?.changes.length ===
        count,
      MANY,
      CHANGED
    )
    .catch(async (failed) => {
      const seen = JSON.stringify(await copyOf(owner, MANY));
      throw new Error(`the copy isn't taken back with its changes: ${seen}: ${failed.message}`);
    });
  assert.ok(!(await inHome(owner, home)).includes('many'));
  assert.deepEqual(await snapshot(owner, MANY), many);

  for (const page of [owner, guest]) assert.deepEqual(page.errors, []);
});
