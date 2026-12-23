import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { boot, opfs, ready, run, shows, ui } from './bios.mjs';
import { chrome } from './shell-fixture.mjs';

async function read(page, path) {
  return page.evaluate(async (path) => {
    let dir = await navigator.storage.getDirectory();
    const names = path.split('/');
    const name = names.pop();
    for (const part of names) dir = await dir.getDirectoryHandle(part);
    return (await (await dir.getFileHandle(name)).getFile()).text();
  }, path);
}

test('boots into bash -i in the terminal and keeps what it writes in OPFS', async (t) => {
  const page = await chrome.page(t);
  await boot(page);
  assert.equal(await page.evaluate(() => crossOriginIsolated), true);

  await run(page, 'echo "sum $((6 * 7))"');
  await shows(page, 'sum 42');

  await run(page, 'seq 3 | tac | tr "\\n" " " > booted.txt; cat booted.txt; echo; pwd');
  await shows(page, '3 2 1');
  await shows(page, '/home');
  assert.equal(await read(page, 'home/booted.txt'), '3 2 1 ');
  await page.screenshot(new URL('shell.png', page.dir));

  await page.reload();
  await ready(page);
  assert.ok((await opfs(page)).includes('home/booted.txt'));
  assert.equal(await read(page, 'home/booted.txt'), '3 2 1 ');

  await run(page, 'echo "words $(wc -w < booted.txt)"');
  await shows(page, 'words 3');
  assert.deepEqual(page.errors, []);
});

test('reaches npm over HTTPS with curl and the everyday tools', async (t) => {
  const page = await chrome.page(t);
  await boot(page);
  await run(
    page,
    "curl -sS https://registry.npmjs.org/@ai-ecoverse/wasm-bash/5.3.0-7 | jq -r '.name | ascii_upcase'"
  );
  await shows(page, '@AI-ECOVERSE/WASM-BASH');
  await run(
    page,
    'echo \'{"tool":"jq"}\' | jq -r .tool | grep -c jq | awk \'{ print "found " $1 }\''
  );
  await shows(page, 'found 1');
  await run(page, 'find /usr/bin -name "less" | head -1');
  await shows(page, '/usr/bin/less');
  await run(page, 'seq 3 | xargs -n 1 echo | wc -l | sed "s/^/xargs ran /"');
  await shows(page, 'xargs ran 3');
  await run(page, 'which bash; which nope 2>/dev/null; echo "which says $?"');
  await shows(page, '/usr/bin/bash');
  await shows(page, 'which says 1');
  await run(
    page,
    'mkdir -p leaf/twig && touch leaf/twig/bud.txt && tree --noreport leaf | tail -1 | sed "s/^.* /tree drew /"'
  );
  await shows(page, 'tree drew bud.txt');
  await run(
    page,
    'printf "one\\ntwo\\n" > a.txt; printf "one\\nthree\\n" > b.txt; cp a.txt c.txt; diff -u a.txt b.txt | patch -s c.txt && cmp b.txt c.txt && echo "patched $((6 * 7))"'
  );
  await shows(page, 'patched 42');
  await run(page, 'printf "alpha\\nbeta\\n" | rg -c bet | sed "s/^/rg piped /"');
  await shows(page, 'rg piped 1');
  await run(
    page,
    'mkdir -p hay && echo needle > hay/stack.txt && cd hay && bash -c "rg -l needle" | sed "s/^/rg found /"; cd /home'
  );
  await shows(page, 'rg found stack.txt');
  await run(page, '(umask 077; : > private.txt); stat -c "umask made %a" private.txt');
  await shows(page, 'umask made 600');
  await run(
    page,
    'gawk \'BEGIN { s = "/inet/tcp/8461/0/0"; print "hello over tcp" |& s; close(s) }\' & sleep 1; exec 3<>/dev/tcp/127.0.0.1/8461; head -1 <&3 | sed "s/^/bash read: /"; exec 3<&-; wait'
  );
  await shows(page, 'bash read: hello over tcp');
  assert.deepEqual(page.errors, []);
});

test('waits for an updated service worker before opening the shell', async (t) => {
  const page = await chrome.page(t);
  const current = await readFile(new URL('../../src/sw.js', import.meta.url), 'utf8');
  chrome.overrides.set('/sw.js', current.replace('...isolation, ', ''));
  await page.goto('/');
  await page.until(() => location.pathname === '/os/');
  assert.equal(await page.evaluate(() => crossOriginIsolated), false);
  chrome.overrides.delete('/sw.js');

  await boot(page);
  assert.equal(await page.evaluate(() => crossOriginIsolated), true);
  await run(page, 'echo "upgraded $((1 + 1))"');
  await shows(page, 'upgraded 2');
});

test('boots into the SLICC UI with every panel slicc-spectrum has, and no Guest files without an agent: a file from the terminal shows up in the tree, opens and edits in a tab, and stays', async (t) => {
  const page = await chrome.page(t);
  await ui(page);
  await boot(page);
  await page.within(
    5 * 60 * 1000,
    () => window.ui.app().model.updates.ready() && !window.ui.app().dock.api.getPanel('updates')
  );
  assert.deepEqual(
    await page.evaluate(() =>
      window.ui
        .app()
        .dock.api.panels.map((panel) => panel.id.replace(/^terminal:.*/, 'terminal'))
        .sort()
    ),
    ['agents', 'files', 'terminal']
  );
  assert.match(await page.evaluate(() => window.ui.app().dock.api.activePanel?.id), /^terminal:/);
  assert.deepEqual(
    await page.evaluate(() => [
      window.ui.app().surfaces.some((surface) => surface.id === 'updates'),
      !!window.ui.app().model.updates,
    ]),
    [true, true]
  );
  const OMITTED = [];
  assert.deepEqual(
    await page.evaluate(async () => {
      const { surfaces } = await import(
        '/node_modules/@ai-ecoverse/slicc-spectrum/dist/slicc-ui.js'
      );
      const here = window.ui.app().surfaces.map(({ id }) => id);
      return surfaces.map(({ id }) => id).filter((id) => !here.includes(id));
    }),
    OMITTED,
    'the page leaves out a surface of slicc-spectrum'
  );
  assert.deepEqual(
    await page.evaluate(() =>
      ['network', 'guest-files'].map(
        (id) => !!window.ui.app().shadowRoot.querySelector(`[data-surface="${id}"]`)
      )
    ),
    [true, false],
    'without an agent, Network has a button and Guest files has none'
  );

  await run(
    page,
    'mkdir -p notes && echo "first $((2 * 21))" > notes/today.md; cat notes/today.md'
  );
  await shows(page, 'first 42');
  await page.until(() => window.ui.tree().paths.includes('home/notes/today.md'));
  await page.evaluate(() => {
    const { tree } = window.ui.tree();
    tree.getItem('home/').expand();
    tree.getItem('home/notes/').expand();
    tree.getItem('home/notes/today.md').select();
  });
  const path = '/home/notes/today.md';
  const shown = (text) =>
    page.until(([path, text]) => window.ui.code(path).includes(text), [path, text]);
  await shown('first 42');

  await page.evaluate((path) => window.ui.button(path, 'Edit').click(), path);
  await page.until((path) => !!window.ui.view(path).shadowRoot.querySelector('textarea'), path);
  await page.evaluate((path) => {
    const area = window.ui.view(path).shadowRoot.querySelector('textarea');
    area.value = '# edited in SLICC\n';
    area.dispatchEvent(new Event('input'));
    area.focus();
  }, path);
  await page.press('s', 'ctrl');
  await shown('# edited in SLICC');
  await run(page, 'cat notes/today.md');
  await shows(page, '# edited in SLICC');
  await run(page, 'echo "and from bash" >> notes/today.md');
  await shown('and from bash');
  await page.screenshot(new URL('ui.png', page.dir));

  await page.reload();
  await ready(page);
  await shown('and from bash');
  await run(page, 'echo "lines $(wc -l < notes/today.md)"');
  await shows(page, 'lines 2');
  assert.deepEqual(page.errors, []);
});
