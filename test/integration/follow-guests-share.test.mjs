import assert from 'node:assert/strict';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { CLI } from './cli.mjs';
import { script, watchOnly } from './follow-guests-fixture.mjs';
import {
  accept,
  controls,
  gone,
  guestDoes,
  hasNone,
  helpers,
  homeOf,
  press,
  SHARED,
  shares,
  shot,
  tree,
} from './guest-files-fixture.mjs';
import {
  COPIED,
  changesAre,
  confirms,
  copyIs,
  MAKE_SITE,
  picks,
  puts,
  SECRETS,
  SITE,
  sends,
  sha,
  snapshot,
  startShare,
  turnsOn,
} from './guest-share-fixture.mjs';
import { shoot } from './shots.mjs';

const CHANGED = { 'index.md': 'Welcome, everybody.\n', 'new.md': 'Something new.\n' };
const PLAN = 'The guest’s plan.\n';

script(
  'Change the copy',
  'guest-change',
  ['cd ~/site', ...puts(CHANGED), 'rm old.md'].join('\n'),
  'Done changing.'
);
script(
  'Change the linked copy',
  'guest-change-linked',
  ['cd ~/proj', ...puts({ 'docs/plan.md': PLAN })].join('\n'),
  'Done with the linked one.'
);

const texts = (files) =>
  Object.fromEntries(Object.entries(files).map(([path, { text }]) => [path, text]));

test('the owner shares a copy of a folder with a guest: the preview says what is copied and what stays out, nothing of the owner’s changes until it is accepted, and only the owner’s page can share', {
  timeout: 20 * 60 * 1000,
}, async (t) => {
  const pair = await startShare(t, { make: MAKE_SITE });
  const { guest, owner } = pair;
  const before = await snapshot(owner, SITE);

  const seen = await picks(owner, SITE);
  assert.match(seen.says, /^5 files \(69\D/);
  delete seen.says;
  assert.deepEqual(seen, {
    count: 5,
    left: {
      secret: ['.env', 'server.pem', '.ssh'],
      link: ['outside.md'],
      large: ['film.bin'],
      repository: ['other'],
      hidden: ['.cache'],
    },
    ignored: 1,
    linked: false,
    newer: [],
    error: '',
  });
  await shoot(owner, 'guest-share-preview');
  await turnsOn(owner, '.env');
  await sends(owner);
  await copyIs(owner, SITE, 'ready');
  const home = await homeOf(owner);
  const copied = { ...COPIED, '.env': SECRETS['.env'], 'inside.md': COPIED['index.md'] };
  assert.deepEqual(texts(await tree(owner, `${home}/site`)), copied);
  assert.deepEqual(await snapshot(owner, SITE), before);

  const { device, follower } = await watchOnly(pair);
  await follower.evaluate(helpers);
  await follower.within(5 * 60 * 1000, () =>
    (document.querySelector('slicc-app').model.guests?.list() ?? []).some((seat) => seat.connected)
  );
  const alone = async () => {
    await follower.evaluate(() => document.querySelector('slicc-app').show('network'));
    await follower.until(() => !!window.netPanel()?.querySelector('li[data-seat]'));
    await hasNone(follower);
  };
  await hasNone(guest);
  await alone();
  await controls({ device, follower, owner });
  await alone();

  await guestDoes(pair, 'Change the copy', 'Done changing.');
  await changesAre(owner, SITE, [
    ['index.md', 'modified', 'accept'],
    ['new.md', 'added', 'accept'],
    ['old.md', 'deleted', 'accept'],
  ]);
  assert.deepEqual(await snapshot(owner, SITE), before);
  await shot(owner, 'guest-share-changes', { show: 'guest-files' });

  await accept(owner, 'index.md', CHANGED['index.md']);
  await press(owner, '[data-action="accept-all"]');
  await owner.until(() => window.deep('slicc-confirm')?.heading === 'Accept 1 file?');
  await confirms(owner);
  await gone(owner, 'new.md');
  const { './old.md': old, ...rest } = before.files;
  const taken = {
    ...rest,
    './index.md': sha(CHANGED['index.md']),
    './new.md': sha(CHANGED['new.md']),
  };
  assert.deepEqual((await snapshot(owner, SITE)).files, { ...taken, './old.md': old });
  await press(owner, '[data-action="delete-files"]');
  await owner.until(() => window.deep('slicc-confirm')?.heading === 'Delete 1 file?');
  await confirms(owner);
  await gone(owner, 'old.md');
  assert.deepEqual((await snapshot(owner, SITE)).files, taken);

  for (const page of [owner, guest, follower]) assert.deepEqual(page.errors, []);
});

test('the owner shares a copy of a folder that a computer shares, and accepting a guest’s change writes it on that computer, where no one else can read it who couldn’t before', {
  skip: !CLI,
  timeout: 20 * 60 * 1000,
}, async (t) => {
  const pair = await startShare(t, { make: 'true' });
  const { guest, owner } = pair;
  const { dir } = await shares(t, owner);
  await mkdir(join(dir, 'docs'));
  await writeFile(join(dir, 'docs', 'plan.md'), 'The owner’s plan.\n', { mode: 0o600 });
  await owner.within(
    30000,
    (path) => window.kernel(({ fs }) => fs.exists(path)),
    `${SHARED}/docs/plan.md`
  );
  const linked = await picks(owner, SHARED, { without: '/mnt/ref-node' });
  assert.deepEqual([linked.count, linked.left, linked.linked, linked.error], [2, {}, true, '']);
  await sends(owner);
  await copyIs(owner, SHARED, 'ready');
  const home = await homeOf(owner);
  assert.deepEqual(texts(await tree(owner, `${home}/proj`)), {
    'docs/plan.md': 'The owner’s plan.\n',
    'theirs.txt': 'from the host\n',
  });
  await guestDoes(pair, 'Change the linked copy', 'Done with the linked one.');
  await changesAre(owner, SHARED, [['docs/plan.md', 'modified', 'accept']]);
  assert.equal(await readFile(join(dir, 'docs', 'plan.md'), 'utf8'), 'The owner’s plan.\n');
  await accept(owner, 'docs/plan.md', PLAN);
  assert.equal(await readFile(join(dir, 'docs', 'plan.md'), 'utf8'), PLAN);
  const { mode } = await stat(join(dir, 'docs', 'plan.md'));
  assert.equal(mode & 0o077, 0, `others can read the file: ${(mode & 0o777).toString(8)}`);
  assert.equal(await readFile(join(dir, 'theirs.txt'), 'utf8'), 'from the host\n');

  for (const page of [owner, guest]) assert.deepEqual(page.errors, []);
});
