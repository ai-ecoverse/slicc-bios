import assert from 'node:assert/strict';
import { test } from 'node:test';
import { moved, sh, state } from './six-import-fixture.mjs';

const notice = (page) =>
  page.evaluate(
    () =>
      document
        .querySelector('slicc-app')
        ?.model?.notices?.list()
        .find(({ id }) => id === 'six-import') ?? null
  );

test('after the move, the agent imports the export in place: the files leave /slicc-fs, the export directory is deleted and the hand-off key goes', {
  timeout: 30 * 60 * 1000,
}, async (t) => {
  state.mode = 'ok';
  const { page, dir } = await moved(t);
  await page.within(5 * 60 * 1000, () => localStorage.getItem('slicc-os.six-import') === null);

  const after = await sh(
    page,
    `cat /root/v6/home-user/notes.txt; test ! -e /slicc-fs/home/user/notes.txt && echo gone-from-slicc-fs; test ! -e ${dir} && echo export-removed`
  );
  assert.equal(after.out, 'six notes\ngone-from-slicc-fs\nexport-removed\n', after.out);
  assert.equal(await notice(page), null);
  assert.equal(await page.evaluate(() => localStorage.getItem('slicc-os.six')), 'upgraded');
  assert.deepEqual(page.errors, []);
});
