import { join } from 'node:path';
import { test } from 'node:test';
import { bash, dream, dreamer, ended, willDream } from './dreams-fixture.mjs';
import {
  CLI,
  judged,
  laptop,
  listed,
  put,
  ROOT,
  restart,
  seen,
  tidied,
} from './dreams-folders-fixture.mjs';

const BIG = 'x'.repeat(16 * 1024 * 1024);
const half =
  (path, text) =>
  ({ fresh }) =>
    fresh(path) !== null && fresh(path) < text.length;
const placed =
  (path, text) =>
  ({ size }) =>
    size(path) === text.length;
const aside = (path) => (now) => now.aside(path) !== null;

const CHANGES = [
  {
    what: 'a changed note',
    name: 'changed',
    before: { 'big.md': BIG, 'note.md': 'a note\n' },
    command: 'echo more >> big.md; echo changed > note.md',
    after: { 'big.md': `${BIG}more\n`, 'note.md': 'changed\n' },
    stops: { 'half written': half('big.md', BIG) },
  },
  {
    what: 'a moved note',
    name: 'moved',
    before: { 'big.md': BIG, 'note.md': 'a note\n' },
    command: 'mv big.md moved.md; echo changed > note.md',
    after: { 'moved.md': BIG, 'note.md': 'changed\n' },
    stops: {
      'half written': half('moved.md', BIG),
      'set aside': aside('big.md'),
    },
  },
  {
    what: 'a folder whose name changes only in upper and lower case',
    name: 'folder',
    before: { 'plain.md': 'plain\n', 'sub/Case.md': 'a note\n', 'sub/other.md': 'other\n' },
    command: 'mv sub Sub',
    after: { 'Sub/Case.md': 'a note\n', 'Sub/other.md': 'other\n', 'plain.md': 'plain\n' },
    stops: { 'in place': placed('Sub/Case.md', 'a note\n') },
  },
];

test('stopping SLICC while it writes a dream’s changes to a folder of the real slicc CLI loses nothing', {
  skip: !CLI,
  timeout: 60 * 60 * 1000,
}, async (t) => {
  const page = await dreamer(t);
  const shared = await laptop(t, page);
  for (const { what, name, before, command, after, stops } of CHANGES)
    for (const [when, look] of Object.entries(stops))
      for (const first of ['folder', 'agent'])
        await t.test(`stopped when ${what} is ${when}, with the ${first} back first`, async () => {
          const at = `${name}-${when.replace(' ', '-')}-${first}`;
          const dir = join(shared.notes, at);
          const root = `${ROOT}/${at}`;
          await put(dir, before);
          willDream(root, bash(command));
          await dream(page, root);
          await seen(dir, `${what} was ${when}`, look);
          shared.freeze();
          await restart(page, { link: shared.link, root, first });
          const { state, note } = await ended(page, root);
          const finished = state === 'done';
          if (!finished) await restart(page, { link: shared.link, root, first: 'folder' });
          await tidied(page, { root, dir });
          const got = await judged(page, { root, dir, before, after, finished });
          console.log(`${at}: ${state}, ${got}: ${note}`);
          await listed(page, { root, dir });
        });
});
