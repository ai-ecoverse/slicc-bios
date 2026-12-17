import assert from 'node:assert/strict';
import { test } from 'node:test';
import { boot, run, screen, shows } from './bios.mjs';
import { chrome } from './shell-fixture.mjs';

test('lists and kills processes with procps', async (t) => {
  const page = await chrome.page(t);
  await boot(page);
  await run(page, 'sleep 60 & ps | grep -c "[s]leep" | sed "s/^/sleeping /"');
  await shows(page, 'sleeping 1');
  await run(
    page,
    'env kill $(pgrep sleep); sleep 1; ps | grep -c "[s]leep" | sed "s/^/after kill /"'
  );
  await shows(page, 'after kill 0');
  await run(page, 'free | head -1 | grep -c total | sed "s/^/free /"');
  await shows(page, 'free 1');
  assert.deepEqual(page.errors, []);
});

test('Ctrl+Z in the panel stops the foreground job, which stays stopped past its own end until fg runs it', async (t) => {
  const page = await chrome.page(t);
  await boot(page);
  await run(page, "bash -c 'sleep 3; echo slept-$?'");
  await new Promise((resolve) => setTimeout(resolve, 1000));
  await page.press('z', 'ctrl');
  await shows(page, 'Stopped');
  await run(page, 'jobs | sed "s/^/listed: /"');
  await shows(page, 'listed: [1]+  Stopped');
  await new Promise((resolve) => setTimeout(resolve, 5000));
  assert.doesNotMatch(await screen(page), /slept-\d/);
  await run(page, 'fg');
  await shows(page, 'slept-0');
  await run(page, 'jobs | wc -l | sed "s/^/jobs left /"');
  await shows(page, 'jobs left 0');
  assert.deepEqual(page.errors, []);
});

test('clears the screen and reads the terminal size with ncurses-utils', async (t) => {
  const page = await chrome.page(t);
  await boot(page);
  await run(page, 'clear && echo "cleared $((6 * 7))"');
  await shows(page, 'cleared 42');
  await run(
    page,
    '[ "$(tput cols)" = "$(stty size | cut -d " " -f 2)" ] && echo "cols agree $((5 * 5))"'
  );
  await shows(page, 'cols agree 25');
  assert.deepEqual(page.errors, []);
});
