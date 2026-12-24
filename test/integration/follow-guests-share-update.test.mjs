import assert from 'node:assert/strict';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { CLI } from './cli.mjs';
import { script } from './follow-guests-fixture.mjs';
import {
  accept,
  guestDoes,
  homeOf,
  links,
  press,
  SHARED,
  shares,
  tree,
} from './guest-files-fixture.mjs';
import {
  changesAre,
  copyIs,
  copyOf,
  inHome,
  picks,
  preview,
  puts,
  runs,
  SITE,
  sends,
  sendsOrRefuses,
  snapshot,
  startShare,
  takesBack,
} from './guest-share-fixture.mjs';
import { shoot } from './shots.mjs';

const FILES = {
  'both.md': 'As it was copied.\n',
  'dropped.md': 'The owner deletes this.\n',
  'owners.md': 'The owner changes this.\n',
};
const OWNERS = {
  'both.md': 'The owner’s version.\n',
  'owners.md': 'Newer.\n',
  'fresh.md': 'Fresh.\n',
};
const GUESTS = 'The guest’s version.\n';
const MORE = 1500;
const MERGED = 'Both versions.\n';

script(
  'Change my copy',
  'guest-both',
  `cd ~/site\n${puts({ 'both.md': GUESTS })}`,
  'Done changing.'
);
script(
  'Merge both versions',
  'guest-merge',
  `cd ~/site\n${puts({ 'both.md': MERGED })}`,
  'Done merging.'
);
script(
  'Change it once more',
  'guest-more',
  `cd ~/site\n${puts({ 'late.md': 'Late.\n' })}`,
  'Done once more.'
);

const updates = async (owner, path) => {
  const { id } = await copyOf(owner, path);
  await owner.evaluate(() => document.querySelector('slicc-app').show('guest-files'));
  await press(owner, `[data-folder="${id}"] [data-action="update-copy"]`);
  return preview(owner);
};

const texts = (files) =>
  Object.fromEntries(Object.entries(files).map(([path, { text }]) => [path, text]));

test('when owner and guest changed the same file, both versions stay until someone merges them; the owner updates the copy and takes it back, and no copy loses files because a linked folder is ejected or its link drops', {
  skip: !CLI,
  timeout: 40 * 60 * 1000,
}, async (t) => {
  const make = `umask 077; mkdir -p ${SITE} && cd ${SITE}\n${puts(FILES).join('\n')}`;
  const pair = await startShare(t, { make });
  const { guest, owner } = pair;
  assert.equal((await picks(owner, SITE)).count, 3);
  await sends(owner);
  await copyIs(owner, SITE, 'ready');
  const home = await homeOf(owner);

  await runs(owner, `cd ${SITE}; rm dropped.md\n${puts(OWNERS).join('\n')}`, 'cone');
  const owned = await snapshot(owner, SITE);
  await guestDoes(pair, 'Change my copy', 'Done changing.');
  await changesAre(owner, SITE, [['both.md', 'modified', 'owner-changed']]);
  assert.equal(
    await owner.evaluate(() => !!window.deep('li[data-path="both.md"] [data-action="accept"]')),
    false
  );

  const { newer } = await updates(owner, SITE);
  assert.deepEqual(newer, [
    ['both.md', 'modified'],
    ['dropped.md', 'deleted'],
    ['fresh.md', 'added'],
    ['owners.md', 'modified'],
  ]);
  await shoot(owner, 'guest-share-update');
  await sends(owner);
  await copyIs(owner, SITE, 'ready');
  const updated = {
    'both.md': GUESTS,
    'both.md.owner': OWNERS['both.md'],
    'fresh.md': OWNERS['fresh.md'],
    'owners.md': OWNERS['owners.md'],
  };
  assert.deepEqual(texts(await tree(owner, `${home}/site`)), updated);
  await changesAre(owner, SITE, [['both.md', 'modified', 'owner-changed']]);
  assert.deepEqual(await snapshot(owner, SITE), owned);

  await guestDoes(pair, 'Merge both versions', 'Done merging.');
  await changesAre(owner, SITE, [['both.md', 'modified', 'accept']]);
  await accept(owner, 'both.md', MERGED);
  const accepted = await snapshot(owner, SITE);
  assert.equal(await runs(owner, `cat ${SITE}/both.md`), MERGED);

  await guestDoes(pair, 'Change it once more', 'Done once more.');
  await changesAre(owner, SITE, [['late.md', 'added', 'accept']]);
  await takesBack(owner);
  await copyIs(owner, SITE, 'kept');
  await owner.within(
    60000,
    (path) => window.kernel(async ({ fs }) => !(await fs.exists(path))),
    `${home}/site`
  );
  assert.deepEqual(await snapshot(owner, SITE), accepted);
  await changesAre(owner, SITE, [['late.md', 'added', 'accept']]);
  await accept(owner, 'late.md', 'Late.\n');
  assert.equal(await runs(owner, `cat ${SITE}/late.md`), 'Late.\n');

  const { dir, node } = await shares(t, owner);
  assert.equal((await picks(owner, SHARED)).count, 1);
  await sends(owner);
  await copyIs(owner, SHARED, 'ready');
  const eject = () =>
    document.querySelector('slicc-app').model.network.ejectFolder('ref-node/proj');
  await owner.evaluate(eject);
  const away = await updates(owner, SHARED);
  assert.deepEqual(away.newer, [], 'the preview says the owner deleted files of an ejected folder');
  assert.match(away.error, /linked/);
  await press(owner, '[data-action="share-back"]');
  const mounts = () =>
    document.querySelector('slicc-app').model.network.mountFolder('ref-node/proj');
  await owner.evaluate(mounts);
  await copyIs(owner, SHARED, 'ready');
  assert.deepEqual(texts(await tree(owner, `${home}/proj`)), { 'theirs.txt': 'from the host\n' });
  await writeFile(join(dir, 'new.txt'), 'newer\n');
  await owner.within(
    30000,
    (path) => window.kernel(({ fs }) => fs.exists(path)),
    `${SHARED}/new.txt`
  );
  assert.deepEqual((await updates(owner, SHARED)).newer, [['new.txt', 'added']]);
  await owner.evaluate(eject);
  await sendsOrRefuses(owner);
  await owner.evaluate(mounts);
  await copyIs(owner, SHARED, 'ready');
  const between = await tree(owner, `${home}/proj`);
  assert.equal(between['theirs.txt']?.text, 'from the host\n');

  const more = Object.fromEntries(
    Array.from({ length: MORE }, (_, i) => [`more/${i}.txt`, `file ${i}\n`])
  );
  await mkdir(join(dir, 'more'));
  for (const [path, text] of Object.entries(more)) await writeFile(join(dir, path), text);
  await owner.within(
    60000,
    (path, count) => window.kernel(async ({ fs }) => (await fs.readdir(path)).length === count),
    `${SHARED}/more`,
    MORE
  );
  await updates(owner, SHARED);
  await owner.expose('sliccHalfway', () => node.kill());
  await owner.evaluate((path) => {
    const { guestFolders } = document.querySelector('slicc-app').model;
    const off = guestFolders.on('folders', (folders) => {
      const { progress } = folders.find((folder) => folder.path === path) ?? {};
      if (!progress?.done) return;
      off();
      window.droppedAt = progress;
      window.sliccHalfway('true');
    });
  }, SHARED);
  await sends(owner);
  const { done, total } = await owner.within(120000, () => window.droppedAt);
  assert.ok(done < total, `the update was over before the link dropped: ${done} of ${total}`);
  await owner.within(
    120000,
    () =>
      !document
        .querySelector('slicc-app')
        .model.network.status()
        .links?.devices.some(({ state }) => state === 'connected')
  );
  const dropped = await tree(owner, `${home}/proj`);
  assert.equal(dropped['theirs.txt']?.text, 'from the host\n');
  await links(t, owner, dir);
  await copyIs(owner, SHARED, 'ready');
  assert.deepEqual(texts(await tree(owner, `${home}/proj`)), {
    ...more,
    'new.txt': 'newer\n',
    'theirs.txt': 'from the host\n',
  });
  assert.deepEqual((await readdir(dir)).sort(), ['more', 'new.txt', 'theirs.txt']);
  assert.equal(await readFile(join(dir, 'theirs.txt'), 'utf8'), 'from the host\n');
  assert.ok(!(await inHome(owner, home)).includes('.slicc-copying'));

  for (const page of [owner, guest]) assert.deepEqual(page.errors, []);
});
