import assert from 'node:assert/strict';
import { chmod, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { bash, dream, dreamer, ended, willDream } from './dreams-fixture.mjs';
import {
  CLI,
  filesIn,
  judged,
  laptop,
  listed,
  progress,
  put,
  ROOT,
  seen,
  tidied,
} from './dreams-folders-fixture.mjs';

const BIG = 'x'.repeat(16 * 1024 * 1024);

test('a dream over a folder that the real slicc CLI shares writes its changes back there', {
  skip: !CLI,
  timeout: 40 * 60 * 1000,
}, async (t) => {
  const page = await dreamer(t);
  const shared = await laptop(t, page);
  const { notes } = shared;

  for (const [what, name, files, command, after] of [
    [
      'a new file in a new subfolder',
      'new',
      { 'old.md': 'old\n' },
      'mkdir -p deep/er; echo new > deep/er/new.md',
      { 'deep/er/new.md': 'new\n', 'old.md': 'old\n' },
    ],
    [
      'a rename that changes only upper and lower case',
      'case',
      { 'sub/Case.md': 'a note\n', 'sub/other.md': 'other\n' },
      'mv sub/Case.md sub/case.md',
      { 'sub/case.md': 'a note\n', 'sub/other.md': 'other\n' },
    ],
    [
      'a rename of a folder that changes only upper and lower case',
      'folder',
      { 'plain.md': 'plain\n', 'sub/Case.md': 'a note\n', 'sub/other.md': 'other\n' },
      'mv sub Sub',
      { 'Sub/Case.md': 'a note\n', 'Sub/other.md': 'other\n', 'plain.md': 'plain\n' },
    ],
    [
      'a rename that changes only how an accent is stored',
      'accent',
      { 'sub/Caf\u00e9.md': 'a note\n' },
      "mv 'sub/Caf\u00e9.md' 'sub/Cafe\u0301.md'",
      { 'sub/Cafe\u0301.md': 'a note\n' },
    ],
  ])
    await t.test(`${what} arrives, and nothing hidden is left`, async () => {
      const dir = join(notes, name);
      const root = `${ROOT}/${name}`;
      await put(dir, files);
      const results = willDream(root, bash(command));
      await dream(page, root);
      const { state, note } = await ended(page, root);
      assert.equal(state, 'done', `${note} ${JSON.stringify(results)}`);
      assert.deepEqual(await filesIn(dir), after);
      assert.equal(progress(dir).hidden, null);
      await judged(page, { root, dir, before: files, after, finished: true });
    });

  await t.test('a note that moves to a name someone else takes meanwhile stays', async () => {
    const dir = join(notes, 'taken');
    await put(dir, { 'mine.md': 'mine\n' });
    const root = `${ROOT}/taken`;
    const first = () => put(dir, { 'taken.md': 'theirs\n' });
    willDream(root, { ...bash('mv mine.md taken.md'), first });
    await dream(page, root);
    const { state, note } = await ended(page, root);
    const now = await filesIn(dir);
    assert.deepEqual(now, { 'mine.md': 'mine\n', 'taken.md': 'theirs\n' }, `${state}: ${note}`);
  });

  await t.test(
    'a dream neither sees nor changes hidden files, and edited notes keep their modes',
    async () => {
      const dir = join(notes, 'hidden');
      const root = `${ROOT}/hidden`;
      const hidden = {
        '.DS_Store': 'finder\n',
        '.obsidian/app.json': '{}\n',
        'sub/.keep': 'keep\n',
      };
      await put(dir, { ...hidden, 'mine.md': 'mine\n', 'note.md': 'a note\n' });
      const modes = { 'mine.md': 0o600, 'note.md': 0o640 };
      for (const [path, mode] of Object.entries(modes)) await chmod(join(dir, path), mode);
      for (const [command, text, said] of [
        [
          'find . -name ".*" -type f; echo changed > note.md; echo changed > mine.md',
          'changed\n',
          /^Filed/,
        ],
        ['echo mine > .mine; echo again > note.md', 'changed\n', /\.mine\..*as before: note\.md/],
      ]) {
        const results = willDream(root, bash(command));
        await dream(page, root, ['find']);
        const { state, note } = await ended(page, root);
        assert.equal(state, 'done', note);
        assert.match(note, said);
        assert.deepEqual(results, ['<empty>']);
        assert.deepEqual(await filesIn(dir), { ...hidden, 'mine.md': text, 'note.md': text });
        for (const [path, mode] of Object.entries(modes))
          assert.equal((await stat(join(dir, path))).mode & 0o777, mode, path);
      }
    }
  );

  await t.test(
    'a link that drops in the middle of the write-back and is back after a minute loses nothing',
    async () => {
      const dir = join(notes, 'dropped');
      const root = `${ROOT}/dropped`;
      const before = { 'big.md': BIG, 'note.md': 'a note\n' };
      const after = { 'moved.md': BIG, 'note.md': 'changed\n' };
      await put(dir, before);
      willDream(root, bash('mv big.md moved.md; echo changed > note.md'));
      await dream(page, root);
      const half = ({ fresh }) => fresh('moved.md') !== null && fresh('moved.md') < BIG.length;
      const at = await seen(dir, 'moved.md was half written', half);
      shared.drop();
      console.log(`dropped the link with ${at.fresh('moved.md')} bytes of moved.md`);
      const away = await ended(page, root, 60_000).catch(() => null);
      await shared.link();
      const { state, note } = away ?? (await ended(page, root));
      const tidy = await tidied(page, { root, dir });
      const finished = state === 'done';
      const got = await judged(page, { root, dir, before, after, finished });
      console.log(
        `the dream ended ${away ? 'without' : 'with'} the link: ${state}, ${got}, nothing hidden ${tidy} s later: ${note}`
      );
      await listed(page, { root, dir });
    }
  );
});
