import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ready } from './bios.mjs';
import { bash, dream, dreamer, ended, FILED, keyOf, sh, willDream } from './dreams-fixture.mjs';

const KB = '/home/cone/kb';
const USER = `dream-${keyOf(KB)}`;
const LOOK = [
  'id -un',
  'id -Gn',
  'cat old.md',
  'echo x | tee /home/cone/planted.md',
  'cat /home/cone/other.md',
  'ls /mnt',
  'echo new > new.md',
].join('; ');

const JOIN = `while IFS=: read -r name password gid members; do
  case $name in cone|sudo|dialout) members="${'$'}{members:+$members,}${USER}" ;; esac
  echo "$name:$password:$gid:$members"
done < /etc/group > /tmp/group && cat /tmp/group > /etc/group`;

const groups = (page) => sh(page, `id -Gn ${USER}`);

test('a real dream over a bundle in the cone’s home files into it as a kernel user of its own, lists, searches and reads the cone’s other files, and asks nobody', {
  timeout: 20 * 60 * 1000,
}, async (t) => {
  const page = await dreamer(t);
  await sh(
    page,
    `umask 077; mkdir -p ${KB} && echo old > ${KB}/old.md; echo other > ~/other.md`,
    'cone'
  );
  await sh(page, 'echo public > /tmp/public.md');
  const results = willDream(
    KB,
    bash(LOOK),
    { name: 'read', input: { path: '/home/cone/other.md' } },
    { name: 'read', input: { path: '/tmp/public.md' } },
    { name: 'ls', input: { path: '/tmp' } },
    { name: 'ls', input: { path: '/home/cone' } },
    { name: 'grep', input: { pattern: 'other', path: '/home/cone', glob: 'other.md' } }
  );
  await dream(page, KB, ['id', 'tee']);
  const { state, note } = await ended(page, KB);
  assert.deepEqual([state, note], ['done', FILED], JSON.stringify(results));

  const [look, other, open, shut, listing, found] = results;
  const [who, member, old] = look.split('\n');
  assert.deepEqual([who, member, old], [USER, `${USER} users`, 'old'], look);
  assert.match(look, /tee: \/home\/cone\/planted\.md: No such file or directory/);
  assert.match(look, /cat: \/home\/cone\/other\.md: No such file or directory/);
  assert.match(look, /'\/mnt': No such file or directory/);
  assert.equal(other, 'other\n');
  assert.match(open, /SLICC reads no file in this folder for a dream/);
  assert.match(shut, /SLICC reads no file in this folder for a dream/);
  assert.match(listing, /^kb\/$/m);
  assert.match(listing, /^other\.md$/m);
  assert.match(found, /^other\.md:1: other$/m);

  assert.equal(
    await sh(page, `cd ${KB} && cat new.md old.md && stat -c %U new.md`),
    'new\nold\ncone\n'
  );
  await sh(page, '[ ! -e /home/cone/planted.md ]');
  const asked = await page.evaluate(() => {
    const { approvals } = document.querySelector('slicc-app').model;
    return [approvals.list().length, approvals.history().length];
  });
  assert.deepEqual(asked, [0, 0]);

  assert.equal(await groups(page), `${USER} users\n`);
  await sh(page, JOIN);
  assert.match(await groups(page), / cone/);
  await page.reload();
  await ready(page);
  assert.equal(await groups(page), `${USER} users\n`);
  assert.deepEqual(page.errors, []);
});
