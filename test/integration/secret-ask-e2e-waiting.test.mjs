import assert from 'node:assert/strict';
import { test } from 'node:test';
import { boot, prompt, run, screen, shows } from './bios.mjs';
import { startFakeVault } from './fake-vault.mjs';
import {
  answered,
  cancels,
  chrome,
  denySecret,
  listed,
  onScreen,
  secrets,
  waitFor,
} from './secret-ask-e2e-fixture.mjs';

test('a second tab’s terminal asks while the first tab’s waits: it gets EAGAIN and no id, the first ends only by its own Deny, and its next ask gets a fresh id and its own answer', async (t) => {
  const fake = await startFakeVault({ secrets: [] });
  t.after(() => fake.close());
  const setup = `() => { if (location.origin === ${JSON.stringify(new URL(chrome.url).origin)}) localStorage.setItem('slicc-os.vault-origin', ${JSON.stringify(fake.origin)}); }`;
  const a = await chrome.page(t);
  await a.init(setup);
  await boot(a);
  await a.until(() => document.querySelector('slicc-app').model.vault?.availability() === 'ready');
  const b = await a.tab();
  await b.init(setup);
  await boot(b);
  await a.until(() => document.querySelector('slicc-app').model.tabs?.state().role === 'owner');
  await b.until(() => document.querySelector('slicc-app').model.tabs?.state().role === 'follower');
  await a.evaluate(() => {
    globalThis.seen = [];
    globalThis.ended = [];
    const { approvals } = document.querySelector('slicc-app').model;
    const note = (list) => {
      for (const item of list) {
        if (item.kind === 'secret' && !globalThis.seen.includes(item.id))
          globalThis.seen.push(item.id);
      }
    };
    note(approvals.list());
    approvals.on('approvals', note);
    approvals.on('ended', (event) => globalThis.ended.push(event));
  });
  const attempts = () =>
    fake.log
      .filter((entry) => entry.role === 'page' && entry.op === 'ask')
      .map((entry) => [entry.name, entry.stamp.uid, entry.stamp.tag, entry.requester.where]);
  const tagOf = (tab) => JSON.stringify({ kind: 'user', where: `terminal:${tab}` });
  const tabIn = (text, mark) => text.match(new RegExp(`${mark}-TAB=([^.\\s$"]+)\\.`))?.[1];
  const since = (text, mark) => text.slice(text.lastIndexOf(mark));

  await a.send('Page.bringToFront');
  await shows(a, prompt);
  await run(a, 'clear; echo "A-TAB=$SLICC_TAB."; sealed ask KELP_TOKEN; echo "A-EXIT=$?."');
  const [own] = await listed(a, 1);
  assert.deepEqual(
    [
      own.name,
      own.mode,
      own.requester.kind,
      own.requester.where,
      own.process.exe,
      own.process.argv.slice(1),
    ],
    ['KELP_TOKEN', 'enter', 'user', 'a terminal', '/usr/bin/sealed', ['ask', 'KELP_TOKEN']]
  );
  await waitFor(
    `spectrum’s dialog for ${own.id} in the first tab with the vault’s frame loaded for it`,
    async () => ({
      ...(await onScreen(a)),
      loaded: fake.log.some(
        (entry) => entry.role === 'value' && entry.op === 'value' && entry.request === own.id
      ),
    }),
    (state) =>
      state.loaded &&
      state.frames.includes(own.id) &&
      state.dialogs.some(
        (dialog) => dialog.approval === own.id && !dialog.gone && dialog.open !== false
      )
  );
  const tabA = tabIn(await screen(a), 'A');

  await b.send('Page.bringToFront');
  await shows(b, prompt);
  await run(
    b,
    'clear; echo "B-TAB=$SLICC_TAB."; sealed ask DUNE_TOKEN --reveal; echo "B-FIRST=$?."'
  );
  const refused = await waitFor(
    'the exit status of the second tab’s ask on its own terminal',
    () => screen(b),
    (text) => /B-FIRST=\d+\./.test(text)
  );
  const tabB = tabIn(refused, 'B');
  assert.ok(tabA && tabB && tabA !== tabB, `the terminals print their tabs as ${tabA} and ${tabB}`);
  assert.match(
    since(refused, 'B-TAB='),
    /^B-TAB=[^.\s$"]+\.\s*sealed: DUNE_TOKEN: another request is pending\s*B-FIRST=4\./
  );
  const both = await waitFor(
    'both tabs’ asks in the vault’s log',
    attempts,
    (list) => list.length === 2
  );
  assert.deepEqual(both, [
    ['KELP_TOKEN', 0, tagOf(tabA), 'a terminal'],
    ['DUNE_TOKEN', 0, tagOf(tabB), 'a terminal'],
  ]);
  assert.deepEqual(await secrets(a), [own]);
  assert.deepEqual(await a.evaluate(() => globalThis.seen), [own.id]);
  assert.deepEqual(await a.evaluate(() => globalThis.ended), []);
  assert.deepEqual(cancels(fake), []);
  const waiting = await onScreen(a);
  assert.deepEqual([...new Set(waiting.frames)], [own.id]);
  assert.deepEqual(
    waiting.dialogs.map((dialog) => [dialog.approval, dialog.gone, dialog.open !== false]),
    [[own.id, null, true]]
  );
  const pending = await screen(a);
  assert.doesNotMatch(pending, /A-EXIT=\d/);
  assert.doesNotMatch(pending, /DUNE_TOKEN|another request is pending/);

  await a.send('Page.bringToFront');
  await denySecret(a, own.id);
  const denied = await waitFor(
    'the first tab’s exit status after its own Deny',
    () => screen(a),
    (text) => /A-EXIT=\d+\./.test(text)
  );
  assert.match(
    since(denied, 'A-TAB='),
    /^A-TAB=[^.\s$"]+\.\s*sealed: KELP_TOKEN: cancelled\s*A-EXIT=1\./
  );
  const ends = await waitFor(
    `the vault’s cancel of ${own.id}`,
    () => cancels(fake),
    (list) => list.length > 0
  );
  assert.deepEqual(ends, [{ request: own.id, reason: null }]);
  await answered(a, 'A-EXIT=1.');
  assert.doesNotMatch(await screen(b), /KELP_TOKEN|cancelled/);

  await answered(b, 'B-FIRST=4.');
  await run(b, 'V=$(sealed ask DUNE_TOKEN --reveal); echo "B-SECOND=$V-$?."');
  const [fresh] = await waitFor(
    'the second tab’s next ask listed under a new id',
    () => secrets(a),
    (list) => list.length === 1 && list[0].id !== own.id
  );
  assert.deepEqual(
    [
      fresh.name,
      fresh.mode,
      fresh.requester.kind,
      fresh.requester.where,
      fresh.process.argv.slice(1),
    ],
    ['DUNE_TOKEN', 'enter', 'user', 'a terminal', ['ask', 'DUNE_TOKEN', '--reveal']]
  );
  assert.deepEqual(
    await waitFor(
      'the second tab’s next ask in the vault’s log',
      attempts,
      (list) => list.length === 3
    ),
    [...both, ['DUNE_TOKEN', 0, tagOf(tabB), 'a terminal']]
  );
  assert.deepEqual(await a.evaluate(() => globalThis.seen), [own.id, fresh.id]);
  await a.send('Page.bringToFront');
  await waitFor(
    `spectrum’s dialog for ${fresh.id} in the first tab with the vault’s frame loaded for it`,
    async () => ({
      ...(await onScreen(a)),
      loaded: fake.log.some(
        (entry) => entry.role === 'value' && entry.op === 'value' && entry.request === fresh.id
      ),
    }),
    (state) =>
      state.loaded &&
      state.frames.includes(fresh.id) &&
      state.dialogs.some(
        (dialog) => dialog.approval === fresh.id && !dialog.gone && dialog.open !== false
      )
  );
  fake.set({ typed: { request: fresh.id, value: 'dune-fixture-value-5c2e' } });
  const answer = await waitFor(
    'the second tab’s next ask answered on its own terminal',
    () => screen(b),
    (text) => /B-SECOND=[^\s$"]*-\d+\./.test(text)
  );
  assert.match(since(answer, 'B-FIRST=4.'), /B-SECOND=dune-fixture-value-5c2e-0\./);
  const typed = await waitFor(
    `the vault’s seal for ${fresh.id}`,
    () =>
      fake.log
        .filter(
          (entry) => entry.role === 'value' && ['sealed', 'allowed', 'entered'].includes(entry.op)
        )
        .map((entry) => [entry.op, entry.request, entry.name]),
    (list) => list.length > 0
  );
  assert.deepEqual(typed, [['sealed', fresh.id, 'DUNE_TOKEN']]);
  assert.deepEqual(cancels(fake), [{ request: own.id, reason: null }]);
  assert.doesNotMatch(await screen(a), /DUNE_TOKEN|dune-fixture-value|another request is pending/);
  assert.doesNotMatch(await screen(b), /KELP_TOKEN|cancelled|fnox_proxy_/);
  assert.ok(!a.console.some((line) => line.includes('dune-fixture-value-5c2e')));
  assert.deepEqual(a.errors, []);
  assert.deepEqual(b.errors, []);
});

test('a terminal’s ask made while the fake vault is locked keeps its id through the fixture’s unlock, and only that request settles on the fixture’s Save', async (t) => {
  const fake = await startFakeVault({ locked: true, secrets: [] });
  t.after(() => fake.close());
  const page = await chrome.page(t);
  await page.init(
    `() => { if (location.origin === ${JSON.stringify(new URL(chrome.url).origin)}) localStorage.setItem('slicc-os.vault-origin', ${JSON.stringify(fake.origin)}); }`
  );
  await boot(page);
  const availability = () =>
    page.evaluate(() => document.querySelector('slicc-app').model.vault?.availability() ?? null);
  await waitFor('seven’s vault locked at boot', availability, (state) => state === 'locked');
  await page.evaluate(() => {
    globalThis.seen = [];
    globalThis.ended = [];
    globalThis.heard = [];
    const { approvals, vault } = document.querySelector('slicc-app').model;
    const note = (list) => {
      for (const item of list) {
        if (item.kind === 'secret' && !globalThis.seen.includes(item.id))
          globalThis.seen.push(item.id);
      }
    };
    note(approvals.list());
    approvals.on('approvals', note);
    approvals.on('ended', (event) => globalThis.ended.push(event));
    vault.on('status', (status) =>
      globalThis.heard.push({
        locked: status.locked,
        waiting: (status.waiting ?? []).map((item) => item.id),
      })
    );
  });
  const exited = /SHOAL=[^\s$"]*-\d+\./;
  const asks = () =>
    fake.log
      .filter((entry) => entry.role === 'page' && entry.op === 'ask')
      .map((entry) => entry.name);
  const sealedBy = () =>
    fake.log
      .filter(
        (entry) => entry.role === 'value' && ['sealed', 'allowed', 'entered'].includes(entry.op)
      )
      .map((entry) => [entry.op, entry.request, entry.name]);

  await run(page, 'clear; V=$(sealed ask SHOAL_TOKEN --reveal); echo "SHOAL=$V-$?."');
  const [own] = await listed(page, 1);
  assert.deepEqual(
    [
      own.name,
      own.mode,
      own.requester.kind,
      own.requester.where,
      own.process.exe,
      own.process.argv.slice(1),
    ],
    [
      'SHOAL_TOKEN',
      'enter',
      'user',
      'a terminal',
      '/usr/bin/sealed',
      ['ask', 'SHOAL_TOKEN', '--reveal'],
    ]
  );
  await waitFor(
    `spectrum’s dialog for ${own.id} with the vault’s frame loaded for it while the fake vault is locked`,
    async () => ({
      ...(await onScreen(page)),
      loaded: fake.log.some(
        (entry) => entry.role === 'value' && entry.op === 'value' && entry.request === own.id
      ),
    }),
    (state) =>
      state.loaded &&
      state.frames.includes(own.id) &&
      state.dialogs.some(
        (dialog) => dialog.approval === own.id && !dialog.gone && dialog.open !== false
      )
  );
  assert.equal(await availability(), 'locked');
  assert.equal(fake.state.unlocked, undefined);
  assert.deepEqual(await secrets(page), [own]);
  assert.deepEqual(cancels(fake), []);
  assert.deepEqual(await page.evaluate(() => globalThis.ended), []);
  assert.deepEqual(sealedBy(), []);
  assert.doesNotMatch(await screen(page), exited);

  fake.unlock();
  const heard = await waitFor(
    `the fake vault’s unlocked status reaching seven while ${own.id} waits`,
    () => page.evaluate(() => globalThis.heard),
    (list) => list.some((status) => status.locked === false)
  );
  assert.deepEqual(
    heard
      .slice(heard.findIndex((status) => status.waiting.includes(own.id)))
      .map((status) => `${status.locked ? 'locked' : 'unlocked'}: ${status.waiting.join(' ')}`)
      .filter((line, at, lines) => line !== lines[at - 1]),
    [`locked: ${own.id}`, `unlocked: ${own.id}`]
  );
  await waitFor(
    'seven’s vault ready after the fixture’s unlock',
    availability,
    (state) => state === 'ready'
  );
  assert.deepEqual(await secrets(page), [own]);
  const kept = await onScreen(page);
  assert.deepEqual([...new Set(kept.frames)], [own.id]);
  assert.deepEqual(
    kept.dialogs.map((dialog) => [dialog.approval, dialog.gone, dialog.open !== false]),
    [[own.id, null, true]]
  );
  assert.deepEqual(cancels(fake), []);
  assert.deepEqual(await page.evaluate(() => globalThis.ended), []);
  assert.deepEqual(sealedBy(), []);
  assert.doesNotMatch(await screen(page), exited);

  fake.set({ typed: { request: own.id, value: 'shoal-fixture-value-3b7e' } });
  const answer = await waitFor(
    `the program’s answer for ${own.id} on the terminal`,
    () => screen(page),
    (text) => exited.test(text)
  );
  assert.equal(answer.match(exited)[0], 'SHOAL=shoal-fixture-value-3b7e-0.');
  assert.deepEqual(
    await waitFor(`the vault’s seal for ${own.id}`, sealedBy, (list) => list.length > 0),
    [['sealed', own.id, 'SHOAL_TOKEN']]
  );
  await waitFor(
    `${own.id} gone from the approvals, with no dialog or frame left for it`,
    async () => ({
      ...(await onScreen(page)),
      listed: (await secrets(page)).map((item) => item.id),
    }),
    (state) =>
      !state.listed.includes(own.id) &&
      !state.frames.includes(own.id) &&
      !state.dialogs.some((dialog) => dialog.approval === own.id)
  );
  assert.deepEqual(await secrets(page), []);
  assert.deepEqual(await page.evaluate(() => globalThis.ended), []);
  assert.deepEqual(await page.evaluate(() => globalThis.seen), [own.id]);
  assert.deepEqual(asks(), ['SHOAL_TOKEN']);
  assert.deepEqual(cancels(fake), []);
  assert.equal(fake.state.unlocked, 1);
  assert.ok(!page.console.some((line) => line.includes('shoal-fixture-value-3b7e')));
  assert.deepEqual(page.errors, []);
});
