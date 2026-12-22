import assert from 'node:assert/strict';
import { test } from 'node:test';
import { boot, run, shows } from './bios.mjs';
import { chrome, GIT, offer, packageItems, state } from './packages-fixture.mjs';

const NOTICE = `security:${GIT}`;

const deep = `(selector) => {
  const walk = (root) => {
    const found = root.querySelector(selector);
    if (found) return found;
    for (const element of root.querySelectorAll('*')) {
      const inner = element.shadowRoot && walk(element.shadowRoot);
      if (inner) return inner;
    }
    return null;
  };
  return walk(document);
}`;

const appears = (page, selector, ms = 60000) =>
  page.within(ms, new Function(`return (${deep})(${JSON.stringify(selector)})?.textContent`));

const press = (page, selector) =>
  page.evaluate(new Function(`(${deep})(${JSON.stringify(selector)}).click()`));

test('a git before 2.55.1 installed by hand brings a notice whose button opens Install / Update, the row says the same, and Update there ends both', {
  timeout: 15 * 60 * 1000,
}, async (t) => {
  const page = await chrome.page(t);
  offer({ [GIT]: '2.55.1-1' });
  await boot(page);
  await state(page, 'git', 'available');
  await run(page, `pnpm add -g ${GIT}@2.55.0-23 >/dev/null 2>&1; echo "by hand $((40+$?))"`);
  await shows(page, 'by hand 40', 300000);
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await state(page, 'git', 'outdated');
  const why = /git 2\.55\.0-23 has a known security problem: .*CVE-2026-111760/;
  await page.evaluate(() => document.querySelector('slicc-app').show('chat'));
  assert.match(await appears(page, `[data-notice="${NOTICE}"]`), why);
  await press(page, `[data-notice="${NOTICE}"] [data-action="show-updates"]`);
  assert.match(await appears(page, 'li[data-id="git"] [data-warnings]'), why);

  await press(page, 'li[data-id="git"] [data-action="update"]');
  const ended = await page.within(
    300000,
    (id) => {
      const { notices, updates } = document.querySelector('slicc-app').model;
      const { state, error, log } = updates.packages().find((item) => item.id === 'git');
      if (state === 'failed') return { error, log };
      return state === 'installed' && !notices.list().some((one) => one.id === id) && 'updated';
    },
    NOTICE
  );
  assert.equal(ended, 'updated', JSON.stringify(ended));
  const [row] = await packageItems(page);
  assert.deepEqual([row.version, row.warnings], ['2.55.1-1', undefined]);
  await run(page, 'git --version | sed "s/^/now /"');
  await shows(page, 'now git version 2.55.1');
  assert.deepEqual(page.errors, []);
});
