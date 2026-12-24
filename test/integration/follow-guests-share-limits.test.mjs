import assert from 'node:assert/strict';
import { test } from 'node:test';
import { owners, script } from './follow-guests-fixture.mjs';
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

const MB = 1024 * 1024;
const BIG = '/home/cone/big';
const MANY = '/home/cone/many';
const FILES = 150;
const CHANGED = 30;
const make = [
  `umask 077; mkdir -p ${BIG} ${MANY}`,
  `for i in $(seq 11); do head -c 10000000 /dev/zero > ${BIG}/$i.bin; done`,
  `text=$(printf 'a%.0s' {1..1000}); for i in {100..${99 + FILES}}; do printf %s "$text" > ${MANY}/$i.txt; done`,
].join('\n');

script(
  'Change what is there',
  'guest-overwrite',
  `cd ~/many && text=$(printf 'b%.0s' {1..1000}) && for i in $(ls | head -n ${CHANGED}); do printf %s "$text" > $i; done; ls | wc -l`,
  'Done changing.'
);

function held() {
  window.sliccCutoverKernel = (create) => async (options) => {
    window.pageKernel = await create(options);
    return window.pageKernel;
  };
  window.sliccCutoverKernel.protocol = 'slicc7-cutover-v0';
}

const freeSpace = async (owner, bytes) => {
  const usage = await owner.evaluate(async () => (await navigator.storage.estimate()).usage);
  await owner.send('Storage.overrideQuotaForOrigin', {
    origin: new URL(owners.url).origin,
    ...(bytes === null ? {} : { quotaSize: usage + bytes }),
  });
};

test('a folder that doesn’t fit into a guest’s storage is refused before anything is copied; a copy that fills it up says so, and the owner can take it back with the guest’s changes', {
  timeout: 40 * 60 * 1000,
}, async (t) => {
  const pair = await startShare(t, {
    make,
    init: held,
    made: (page) => freeSpace(page, 300 * MB),
  });
  const { guest, owner } = pair;
  const [big, many] = [await snapshot(owner, BIG), await snapshot(owner, MANY)];

  assert.equal((await picks(owner, BIG)).count, 11);
  await press(owner, '[data-action="share-send"]');
  await owner.within(60000, () => !!window.deep('slicc-guest-share', '[data-error="send"]'));
  const { error } = await preview(owner);
  assert.match(error, /^This needs 105 MB, and this guest's storage has room for \d+ MB\. /);
  const home = await homeOf(owner);
  assert.ok(!(await inHome(owner, home)).some((name) => ['big', '.slicc-copying'].includes(name)));
  assert.equal(await copyOf(owner, BIG), null);
  assert.deepEqual(await snapshot(owner, BIG), big);
  await press(owner, '[data-action="share-back"]');
  await press(owner, '[data-action="share-back"]');
  await freeSpace(owner, null);

  await owner.evaluate(async (user) => {
    const { users } = window.pageKernel;
    const { used } = await users.quota(user);
    await users.setQuota(user, used + 120000);
    users.quota = async () => {
      throw Object.assign(new Error('EBUSY: not counted in time'), { code: 'EBUSY' });
    };
  }, home.split('/').at(-1));
  assert.equal((await picks(owner, MANY)).count, FILES);
  await sends(owner);
  const { note } = await copyIs(owner, MANY, 'failed');
  assert.match(note, /^This guest's storage is full, so copying stopped: /);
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
