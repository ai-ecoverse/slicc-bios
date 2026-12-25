import assert from 'node:assert/strict';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { compare } from '../../src/seed/semver.js';
import { CLI } from './cli.mjs';
import {
  asGuest,
  LEAVE,
  LEFT,
  programsOf,
  script,
  startPair,
  watchOnly,
} from './follow-guests-fixture.mjs';
import {
  accept as accepts,
  controls,
  doubleClick,
  enabled,
  gone,
  guestDoes,
  hasNone,
  helpers,
  homeOf,
  invites,
  open as opens,
  place,
  placed,
  press,
  quoted,
  rows,
  SHARED,
  shares,
  shot,
  tree,
  views,
} from './guest-files-fixture.mjs';

const GIFT = 'The gift is a telescope.';
const FOLDER = '/home/cone/from-guests';
const OWN = 'The owner’s draft.\n';
const SECOND = 'The guest’s second draft.\n';
const CHANGED = 'It has changed since you opened it. Open it again.';
const CLASH =
  'A folder has this name, a name there differs only in upper and lower case, or a link is on the way.';

const FILES = {
  'AGENTS.md': 'Answer in short sentences.\n',
  'draft.md': 'The guest’s first draft.\n',
  'ideas/plan.md': 'Bake, wrap, sing.\n',
  'junk.md': 'Scribbles.\n',
  'later.md': 'More to come.\n',
  'list.md': 'Candles, cups, plates.\n',
  'notes.md': 'Zwei Kannen Tee, drei Löffel Zucker, no newline at the end',
  'skills/tidy/SKILL.md': '---\nname: tidy\ndescription: Tidies up.\n---\nTidy up.\n',
};

const MAKE = [
  'cd ~ && mkdir -p ideas skills/tidy',
  ...Object.entries(FILES).map(([path, text]) => `printf %s ${quoted(text)} > ${path}`),
  LEAVE,
  'id -un',
].join('\n');

script('Make some files', 'guest-make', MAKE, 'Done making.');

const agent = JSON.parse(
  await readFile(new URL('../../src/packages/agent/package.json', import.meta.url), 'utf8')
).dependencies['@ai-ecoverse/slicc-agent'];

const ENDS_PROGRAMS = compare(agent, '10.16.11') >= 0;

const open = (owner, path, text = FILES[path]) => opens(owner, path, text);

const accept = (owner, path, text = FILES[path]) => accepts(owner, path, text);

test('the owner opens the files a guest made and accepts them into a folder, also a linked one, or discards them; what changed since it was opened isn’t accepted; the guest and a linked device, also one with full control, have no Guest files', {
  skip: !CLI,
  timeout: 40 * 60 * 1000,
}, async (t) => {
  const { guest, owner } = await startPair(t);
  await owner.evaluate(helpers);
  const cone = await owner.evaluate(
    (gift, folder, own) =>
      window.kernel(async (client) => {
        const script =
          'umask 022; mkdir "$2"; printf %s "$3" > "$2/draft.md"; umask 077; printf %s "$1" > /home/cone/gift.txt; chown -R cone:cone "$2" /home/cone/gift.txt; id -u cone';
        const made = await client.run(['bash', '-c', script, 'own', gift, folder, own], {
          cwd: '/',
        });
        if (made.status) throw new Error(made.stderr);
        return Number(made.stdout);
      }),
    GIFT,
    FOLDER,
    OWN
  );
  const kept = (files) =>
    Object.fromEntries(Object.entries(files).map(([path, text]) => [path, { text, uid: cone }]));

  await invites({ guest, owner });
  await guestDoes({ guest, owner }, 'Make some files', 'Done making.');
  const home = await homeOf(owner);
  const user = home.split('/').at(-1);
  const left = ENDS_PROGRAMS ? [] : LEFT;
  await owner
    .within(
      20000,
      async (name, wanted) => (await window.programsOf(name)).join() === wanted,
      user,
      left.join()
    )
    .catch(async () => assert.deepEqual(await programsOf(owner, user), left, 'after 20 s'));
  await press(owner, '[data-surface="guest-files"]');
  await owner.within(
    60000,
    (count) => window.deep('slicc-guest-files')?.shadowRoot.textContent.includes(count),
    `${Object.keys(FILES).length} files waiting`
  );
  const listed = (how) => [
    ['steers', 'AGENTS.md', 'open'],
    ['steers', 'skills/tidy/SKILL.md', 'open'],
    ...['draft.md', 'ideas/plan.md', 'junk.md', 'later.md', 'list.md', 'notes.md'].map((path) => [
      'rest',
      path,
      how,
    ]),
  ];
  assert.deepEqual(await rows(owner), listed('open'));

  const { device, follower } = await watchOnly({ guest, owner });
  await follower.evaluate(helpers);
  await follower.within(5 * 60 * 1000, () =>
    (document.querySelector('slicc-app').model.guests?.list() ?? []).some((seat) => seat.connected)
  );
  const here = await owner.evaluate(() => window.guestFilesHere());
  assert.ok(here.model && here.buttons && here.panels && here.named, JSON.stringify(here));
  await guest.evaluate(helpers);
  await hasNone(guest);
  await hasNone(follower);
  await controls({ device, follower, owner });
  await hasNone(follower);

  await place(owner, '~/from-guests');
  await placed(owner, FOLDER);
  assert.deepEqual(await rows(owner), listed('accept'));
  await shot(owner, 'guest-files', { show: 'guest-files' });

  await open(owner, 'AGENTS.md');
  await shot(owner, 'guest-files-open');
  await accept(owner, 'AGENTS.md');
  await accept(owner, 'notes.md');
  const taken = {
    'AGENTS.md': FILES['AGENTS.md'],
    'draft.md': OWN,
    'notes.md': FILES['notes.md'],
  };
  assert.deepEqual(await tree(owner, FOLDER), kept(taken));

  await open(owner, 'junk.md');
  await press(owner, '.foot [data-action="discard"]');
  await views(owner, 'junk.md', 'You discarded this version.');
  await gone(owner, 'junk.md');
  assert.deepEqual(await tree(owner, FOLDER), kept(taken));

  await open(owner, 'later.md');
  await asGuest(owner, user, 'rm later.md && ln -s /home/cone/gift.txt later.md');
  await press(owner, '.foot [data-action="accept"]');
  await views(owner, 'later.md', CHANGED);
  await owner.within(60000, () => !!window.deep('li[data-path="later.md"][data-blocked="link"]'));
  await press(owner, 'li[data-path="later.md"] .open');
  await views(owner, 'later.md', 'It’s a link to another file or folder');
  assert.ok(
    await owner.evaluate(
      (gift) =>
        !window.words(document.body).includes(gift) &&
        !JSON.stringify(document.querySelector('slicc-app').model.guestFolders.list()).includes(
          gift
        ),
      GIFT
    ),
    'the panel shows the owner’s file'
  );
  assert.deepEqual(await tree(owner, FOLDER), kept(taken));

  await open(owner, 'draft.md');
  await views(owner, 'draft.md', OWN.trim());
  await asGuest(owner, user, `printf %s ${quoted(SECOND)} > draft.md`);
  await doubleClick(owner, '.foot [data-action="accept"]');
  await views(owner, 'draft.md', CHANGED);
  await views(owner, 'draft.md', SECOND.trim());
  await enabled(owner, '.foot [data-action="accept"]');
  assert.deepEqual(await tree(owner, FOLDER), kept(taken));
  await accept(owner, 'draft.md', SECOND);
  taken['draft.md'] = SECOND;
  assert.deepEqual(await tree(owner, FOLDER), kept(taken));

  await press(owner, '[data-action="accept-all"]');
  await owner.until(() => window.deep('slicc-confirm')?.heading === 'Accept 2 files?');
  await press(owner, 'sp-alert-dialog [data-action]');
  for (const path of ['ideas/plan.md', 'list.md']) {
    await gone(owner, path);
    taken[path] = FILES[path];
  }
  assert.deepEqual(await rows(owner), [
    ['steers', 'skills/tidy/SKILL.md', 'open'],
    ['rest', 'later.md', 'link'],
  ]);
  assert.deepEqual(await tree(owner, FOLDER), kept(taken));

  const { dir } = await shares(t, owner);
  await press(owner, '[data-action="change-place"]');
  await place(owner, SHARED);
  await placed(owner, SHARED);
  await owner.within(60000, () => !!window.deep('li[data-path="list.md"] [data-action="accept"]'));
  await owner.until(() =>
    window.deep('slicc-guest-files', '[data-linked]')?.textContent.includes('linked from outside')
  );
  await writeFile(join(dir, 'LIST.md'), 'The owner’s list.\n');
  await owner.within(
    30000,
    (path) => window.kernel(async ({ fs }) => (await fs.readdir(path)).includes('LIST.md')),
    SHARED
  );
  await press(owner, 'li[data-path="list.md"] [data-action="accept"]');
  await owner.within(
    60000,
    (why) =>
      window
        .deep('li[data-path="list.md"][data-blocked="clash"] [data-error]')
        ?.textContent.includes(why),
    CLASH
  );
  assert.equal(await readFile(join(dir, 'LIST.md'), 'utf8'), 'The owner’s list.\n');
  assert.deepEqual((await readdir(dir)).sort(), ['LIST.md', 'theirs.txt']);

  await press(owner, 'li[data-path="notes.md"] [data-action="accept"]');
  await gone(owner, 'notes.md');
  assert.deepEqual(await readFile(join(dir, 'notes.md')), Buffer.from(FILES['notes.md']));
  assert.deepEqual((await readdir(dir)).sort(), ['LIST.md', 'notes.md', 'theirs.txt']);
  assert.equal(await readFile(join(dir, 'LIST.md'), 'utf8'), 'The owner’s list.\n');

  for (const page of [owner, guest, follower]) assert.deepEqual(page.errors, []);
});
