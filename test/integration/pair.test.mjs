import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { test } from 'node:test';
import { boot, ready, run } from './bios.mjs';
import { HOST_CDP } from './cli.mjs';
import {
  block,
  blockText,
  chrome,
  cli,
  confirm,
  deviceIs,
  devices,
  enter,
  fragment,
  openNetwork,
  origin,
  pairArgs,
  pairing,
  press,
  rowOf,
  scratch,
  short,
  slicc,
} from './pair-fixture.mjs';

async function confirmDialog(page, label) {
  const find = () => {
    const deep = (root) => {
      const found = root.querySelector('slicc-confirm');
      if (found) return found;
      for (const element of root.querySelectorAll('*')) {
        const inner = element.shadowRoot && deep(element.shadowRoot);
        if (inner) return inner;
      }
      return null;
    };
    return deep(document);
  };
  await page.until(
    ([find, label]) => {
      const dialog = new Function(`return (${find})()`)()?.shadowRoot;
      const button = dialog?.querySelector('dialog[open]')
        ? [...dialog.querySelectorAll('swc-button')].find(
            (item) => item.textContent.trim() === label
          )
        : null;
      button?.click();
      return Boolean(button);
    },
    [find.toString(), label]
  );
}

async function kernelFile(page, name) {
  return page.evaluate(async (name) => {
    const home = await (await navigator.storage.getDirectory()).getDirectoryHandle('home');
    return (await (await home.getFileHandle(name)).getFile()).text();
  }, name);
}

async function shell(page, command, name) {
  await run(page, `${command} > /home/${name}.txt 2>&1; echo $? > /home/${name}.done`);
  await page.until(async (name) => {
    const home = await (await navigator.storage.getDirectory()).getDirectoryHandle('home');
    return home.getFileHandle(`${name}.done`).then(
      async (handle) => (await handle.getFile()).size > 0,
      () => false
    );
  }, name);
  return {
    code: (await kernelFile(page, `${name}.done`)).trim(),
    out: (await kernelFile(page, `${name}.txt`)).trim(),
  };
}

async function listen(t, name, port = 0) {
  const hits = [];
  const server = createServer((request, response) => response.end(`${name} ${request.url}\n`));
  server.on('connection', () => hits.push(name));
  const bound = await new Promise((resolve) => {
    server.once('error', () => resolve(false));
    server.listen(port, '127.0.0.1', () => resolve(true));
  });
  if (!bound) return null;
  t.after(() => server.close());
  return { hits, port: server.address().port };
}

test('seven pairs slicc pair on this computer without CDP: the link carries kernel curl and a folder, survives a reload and a restart of slicc, and Unlink makes slicc forget it', {
  skip: !cli,
  timeout: 20 * 60 * 1000,
}, async (t) => {
  const home = await scratch(t, 'pair-home-');
  const folder = await scratch(t, 'pair-folder-');
  await writeFile(join(folder, 'hello.txt'), 'from the paired folder\n');
  const fixture = await listen(t, 'fixture');
  const decoy = await listen(t, 'decoy');
  const debug = [];
  for (const port of HOST_CDP) {
    const held = await listen(t, `debug ${port}`, port);
    if (held) debug.push(held);
  }
  const page = await chrome.page(t);
  await boot(page);
  await ready(page);
  const args = pairArgs('quay-studio', ['--mount', `${folder}:proj`]);
  const env = { SLICC_LOOPBACK_PORTS: '17191-17191', SLICC_PROTECTED_PORTS: String(decoy.port) };
  let node = slicc(t, args, { home, env });
  const url = await node.url();
  const [port, , fp] = fragment(url);
  assert.equal(port, '17191', url.replace(/\.[^.]+\./, '.…token….'));
  assert.equal(await pairing(page).then((p) => p?.state), 'idle');
  assert.equal(await enter(page, url), null);
  await block(page, 'confirm');
  assert.deepEqual(await pairing(page), { state: 'confirm', code: short(fp) });
  assert.match(
    await blockText(page),
    new RegExp(`^Link SLICC on this computer\\? Code ${short(fp)} `)
  );
  await confirm(page);
  await block(page, 'linked');
  assert.deepEqual(await pairing(page), { state: 'linked', code: short(fp), name: 'quay-studio' });
  assert.match(await blockText(page), new RegExp(`Linked quay-studio \\(${short(fp)}\\)\\.`));
  await press(page, 'done-pairing');
  await block(page, 'idle');
  await node.saw(new RegExp(`paired with (?:seven|SLICC) on ${origin.replaceAll('.', '\\.')} \\(`));
  await deviceIs(page, fp, 'connected');
  const row = (await devices(page)).find((d) => d.id === fp);
  assert.equal(row.mode, 'local');
  assert.equal(row.kind, 'cli');
  assert.equal(row.name, 'quay-studio');
  assert.equal(row.host, 'quay-studio.slicc.internal');
  assert.equal('control' in row, false);
  assert.equal('access' in row, false);
  assert.deepEqual(row.folders, [{ name: 'proj', source: 'quay-studio/proj', readonly: false }]);
  assert.deepEqual(await rowOf(page, fp), {
    state: 'connected',
    mode: 'local',
    kind: 'cli',
    switches: 0,
    note: null,
  });
  assert.deepEqual(
    await shell(
      page,
      `curl -s --noproxy '*' http://quay-studio.slicc.internal:${fixture.port}/hi`,
      'pair-curl'
    ),
    { code: '0', out: 'fixture /hi' }
  );
  for (const { port: blocked, hits } of [...debug, decoy]) {
    const refused = await shell(
      page,
      `curl -s --noproxy '*' http://quay-studio.slicc.internal:${blocked}/json/version`,
      `pair-debug-${blocked}`
    );
    assert.notEqual(refused.code, '0', `${blocked} answered: ${refused.out}`);
    assert.deepEqual(hits, [], `${blocked} saw a connection`);
  }
  await page.evaluate(() =>
    document
      .querySelector('slicc-app')
      .dock.content('network')
      .shadowRoot.querySelector('[data-action="mount-folder"][data-id="quay-studio/proj"]')
      .click()
  );
  await page.until(
    () =>
      document
        .querySelector('slicc-app')
        .dock.content('network')
        .shadowRoot.querySelector('li[data-folder="quay-studio/proj"]')?.dataset.mounted === 'yes'
  );
  assert.deepEqual(await shell(page, 'cat /mnt/quay-studio/proj/hello.txt', 'pair-read'), {
    code: '0',
    out: 'from the paired folder',
  });
  assert.deepEqual(
    await shell(
      page,
      'echo written by seven > /mnt/quay-studio/proj/back.txt && ls /mnt/quay-studio/proj',
      'pair-write'
    ),
    { code: '0', out: 'back.txt\nhello.txt' }
  );
  assert.equal(await readFile(join(folder, 'back.txt'), 'utf8'), 'written by seven\n');

  await page.reload();
  await ready(page);
  await deviceIs(page, fp, 'connected');
  assert.equal(node.urls.length, 1);

  await node.stop();
  await deviceIs(page, fp, 'offline');
  node = slicc(t, args, { home, env });
  assert.equal(fragment(await node.url())[0], port);
  await node.saw(/this computer: quay-studio/);
  await deviceIs(page, fp, 'connected');

  await openNetwork(page);
  await page.evaluate(
    (id) =>
      document
        .querySelector('slicc-app')
        .dock.content('network')
        .shadowRoot.querySelector(`li[data-device="${id}"] [data-action="unlink"]`)
        .click(),
    fp
  );
  await confirmDialog(page, 'Unlink');
  await node.saw(/unlinked by (?:seven|SLICC) on .*; it must pair again to link/);
  await page.until(
    (id) =>
      !document
        .querySelector('slicc-app')
        .dock.content('network')
        .shadowRoot.querySelector(`li[data-device="${id}"]`),
    fp
  );
  assert.deepEqual(
    (await devices(page)).filter((d) => d.id === fp),
    []
  );
  await node.stop();
  const unpair = slicc(t, ['unpair'], { home });
  assert.equal(await unpair.exited, 0, unpair.said.join('\n'));
  assert.match(unpair.out.join('\n'), /^no paired (?:sevens|SLICC instances)$/);
  assert.deepEqual(page.errors, []);
});

test('seven refuses a wrong code, a used link, a stopped slicc and a debugging port, and pairs from the address bar after a confirm', {
  skip: !cli,
  timeout: 15 * 60 * 1000,
}, async (t) => {
  const home = await scratch(t, 'pair-refuse-');
  const watched = [];
  for (const port of HOST_CDP) {
    const held = await listen(t, `debug ${port}`, port);
    if (held) watched.push(held);
  }
  const page = await chrome.page(t);
  await boot(page);
  await ready(page);
  const node = slicc(t, pairArgs('quay-studio'), { home });
  const url = await node.url();
  const [port, token, fp] = fragment(url);
  const wrong = `${origin}/#slicc-pair=${port}.${token.slice(0, -1)}${token.endsWith('A') ? 'B' : 'A'}.${fp}`;
  assert.equal(await enter(page, wrong), null);
  await confirm(page);
  await block(page, 'failed');
  assert.deepEqual(await pairing(page), {
    state: 'failed',
    code: short(fp),
    error:
      'slicc refused this pairing link: it’s wrong, already used or expired. Press Enter in slicc for a new one.',
  });
  assert.match(await blockText(page), /Error: slicc refused this pairing link: it’s wrong/);
  await node.saw(/refused a pairing request from .*: the token is wrong, used or expired/);
  assert.deepEqual(await devices(page), []);
  await press(page, 'retry-pairing');
  await block(page, 'idle');

  for (const blocked of [9222, 9229, 80]) {
    const message = await enter(page, `${origin}/#slicc-pair=${blocked}.${token}.${fp}`);
    assert.match(message, new RegExp(`^SLICC never pairs over port ${blocked}: `));
    assert.equal((await pairing(page)).state, 'idle');
  }
  assert.equal(
    await enter(page, `${origin}/#nothing-here`),
    'That isn’t a pairing link from slicc pair.'
  );

  await page.goto(`/#slicc-pair=9222.${token}.${fp}`);
  await block(page, 'failed');
  assert.equal(
    (await pairing(page)).error,
    'SLICC never pairs over port 9222: it’s a browser’s debugging port.'
  );
  assert.equal(await page.evaluate(() => location.hash), '');
  for (const { port: watchedPort, hits } of watched)
    assert.deepEqual(hits, [], `${watchedPort} saw a connection`);

  await press(page, 'dismiss-pairing');
  await page.goto(`/#slicc-pair=${port}.${token}.${fp}`);
  await block(page, 'confirm');
  assert.equal(await page.evaluate(() => location.hash), '');
  assert.equal(
    await page.evaluate(() =>
      document.querySelector('slicc-app').dock.api.panels.some((p) => p.id === 'network')
    ),
    true
  );
  await confirm(page);
  await block(page, 'linked');
  await deviceIs(page, fp, 'connected');

  await press(page, 'done-pairing');
  assert.equal(await enter(page, url), null);
  await confirm(page);
  await block(page, 'failed');
  assert.match((await pairing(page)).error, /^slicc refused this pairing link/);
  await press(page, 'dismiss-pairing');

  node.node.stdin.write('\n');
  const fresh = await node.url(2);
  await node.stop();
  assert.equal(await enter(page, fresh), null);
  await confirm(page);
  await block(page, 'failed');
  assert.equal(
    (await pairing(page)).error,
    `Nothing answered on port ${port}, or slicc refused this page’s origin: is slicc still running on this computer?`
  );
  await deviceIs(page, fp, 'offline');
  assert.deepEqual(page.errors, []);
});
