import assert from 'node:assert/strict';
import { test } from 'node:test';
import { agentUp, ready } from './bios.mjs';
import { listed, moved, pressNotice, sh, state } from './six-import-fixture.mjs';

test('when the export has no manifest.json, seven keeps the key and says so, even to someone who closed that notice for good before, moves nothing, closing it hides it only until the next start, and Stop trying drops the key for good', {
  timeout: 30 * 60 * 1000,
}, async (t) => {
  state.mode = 'lost';
  const { page, dir } = await moved(t, { dismissed: ['six-import', 'unrelated'] });
  const shown = await page.within(5 * 60 * 1000, () => {
    const found = document
      .querySelector('slicc-app')
      ?.model?.notices?.list()
      .find(({ id }) => id === 'six-import');
    return found ? { body: found.body, actions: found.actions, session: found.session } : null;
  });
  assert.deepEqual(shown, {
    body: 'SLICC 7 couldn’t import what SLICC 6 left in this browser: SLICC 6’s export has no readable manifest.json. SLICC 7 tries again the next time it starts. Stop trying leaves SLICC 6’s files where they are.',
    actions: [{ id: 'six-import-stop', label: 'Stop trying' }],
    session: true,
  });
  assert.equal(await page.evaluate(() => localStorage.getItem('slicc-os.six-import')), dir);
  assert.deepEqual(
    await page.evaluate(() => JSON.parse(localStorage.getItem('slicc-os.notices.dismissed'))),
    ['unrelated']
  );
  const kept = await sh(
    page,
    `cat /slicc-fs/home/user/notes.txt; test -d ${dir} && test ! -e ${dir}manifest.json && echo no-manifest; test ! -e /root/v6 && echo not-moved`
  );
  assert.equal(kept.out, 'six notes\nno-manifest\nnot-moved\n', kept.out);
  await pressNotice(page, '[data-notice="six-import"] [data-dismiss]');
  await page.within(30000, async () => {
    const shell = document.querySelector('slicc-app');
    return !shell.model.notices.list().some(({ id }) => id === 'six-import');
  });
  await page.reload();
  await ready(page);
  await agentUp(page);
  await page.within(5 * 60 * 1000, () =>
    document
      .querySelector('slicc-app')
      ?.model?.notices?.list()
      .some(({ id }) => id === 'six-import')
  );
  assert.equal(await page.evaluate(() => localStorage.getItem('slicc-os.six-import')), dir);
  await pressNotice(page, '[data-notice="six-import"] [data-action="six-import-stop"]');
  await page.within(30000, () => localStorage.getItem('slicc-os.six-import') === null);
  assert.equal(await listed(page), false);
  await page.reload();
  await ready(page);
  await agentUp(page);
  assert.equal(await page.evaluate(() => localStorage.getItem('slicc-os.six-import')), null);
  assert.equal(await listed(page), false);
  assert.deepEqual(
    await page.evaluate(() => JSON.parse(localStorage.getItem('slicc-os.notices.dismissed'))),
    ['unrelated']
  );
  const left = await sh(
    page,
    `test -d ${dir} && test ! -e ${dir}manifest.json && echo no-manifest`
  );
  assert.equal(left.out, 'no-manifest\n', left.out);
  assert.deepEqual(page.errors, []);
});
