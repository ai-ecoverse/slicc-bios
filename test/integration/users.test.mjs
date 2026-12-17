import assert from 'node:assert/strict';
import { test } from 'node:test';
import { actPackage, agentUp, boot, run, screen, shows } from './bios.mjs';
import { chrome, color, narrow, SCAN, TREES, wide } from './users-fixture.mjs';

test('the shell runs as root: whoami, id, ls -l and ps name the users, and git works in a repo', {
  timeout: 35 * 60 * 1000,
}, async (t) => {
  const page = await chrome.page(t);
  await boot(page);
  assert.match(await screen(page), /slicc:\/home# /);
  await agentUp(page);
  await run(
    page,
    'clear; whoami; id; ls -ld /root /home; ps -o user,pid,comm; which agent; echo "listed $((6 * 7))"'
  );
  await shows(page, 'listed 42');
  const text = await screen(page);
  assert.match(text, /^\s*root\b/m);
  assert.match(text, /uid=0\(root\) gid=0\(root\)/);
  assert.match(text, /drwx------\s+\d+\s+root\s+root\b/);
  assert.match(text, /root\s+\d+\s+bash/);
  assert.match(text, /(^|\s)\/usr\/local\/bin\/agent(\s|$)/);
  assert.doesNotMatch(text, /\/share\/pnpm\/(bin\/)?agent/);

  await run(
    page,
    `clear; for d in ${TREES.join(' ')}; do echo "unreadable $d $(find $d ! -perm -o=r | wc -l) $(find $d -type d ! -perm -o=x | wc -l)"; done; echo "checked $((6 * 7))"`
  );
  const scanning = Date.now();
  for (const tree of TREES) {
    const begun = Date.now();
    await shows(page, `unreadable ${tree} `, SCAN).catch(async (error) => {
      throw new Error(
        `find printed nothing for ${tree} within ${Math.round((Date.now() - begun) / 1000)} s (${Math.round((Date.now() - scanning) / 1000)} s since the scan began): ${error.message}\n${await screen(page)}`
      );
    });
    console.log(`scanned ${tree} in ${Math.round((Date.now() - begun) / 1000)} s`);
    const shown = await screen(page);
    assert.match(shown, new RegExp(`unreadable ${tree} 0 0`), shown);
  }
  await shows(page, 'checked 42');

  assert.equal(await actPackage(page, 'git'), 'ok');
  await run(
    page,
    'mkdir -p /home/repo && cd /home/repo && git init -q && echo hi > notes.txt && git status --short; echo "git says $?"'
  );
  await shows(page, 'git says 0');
  assert.match(await screen(page), /\?\? notes\.txt/);
  assert.doesNotMatch(await screen(page), /dubious ownership/);

  await color(page, 'light');
  await page.screenshot(new URL('root-shell-light.png', page.dir));
  await color(page, 'dark');
  await page.screenshot(new URL('root-shell-dark.png', page.dir));
  await color(page, 'light');
  await narrow(page, () =>
    page.evaluate(() => {
      const app = document.querySelector('slicc-app');
      const id = app.dock.api.panels
        .map((panel) => panel.id)
        .findLast((panel) => panel.startsWith('terminal:'));
      app.dock.api.getPanel(id)?.api.setActive();
    })
  );
  await page.screenshot(new URL('root-shell-420.png', page.dir));
  await wide(page);
  assert.deepEqual(page.errors, []);
});
