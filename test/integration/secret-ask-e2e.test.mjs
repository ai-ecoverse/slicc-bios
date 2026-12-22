import assert from 'node:assert/strict';
import { test } from 'node:test';
import { boot, run, screen, shows } from './bios.mjs';
import { startFakeVault } from './fake-vault.mjs';
import {
  answered,
  cancels,
  chrome,
  denySecret,
  dismissElsewhere,
  focusTerminal,
  listed,
  onScreen,
  secrets,
  settled,
  waitFor,
} from './secret-ask-e2e-fixture.mjs';

const AGENT = '{"kind":"agent","agentId":"cone:cone"}';

test('sealed ask from a terminal opens spectrum’s secret dialog with the vault’s frame: the typed value comes back to the program, Deny exits 1, and the session then rests', async (t) => {
  const fake = await startFakeVault({ secrets: [] });
  t.after(() => fake.close());
  const page = await chrome.page(t);
  await page.init(
    `() => { if (location.origin === ${JSON.stringify(new URL(chrome.url).origin)}) localStorage.setItem('slicc-os.vault-origin', ${JSON.stringify(fake.origin)}); }`
  );
  await boot(page);
  await page.until(
    () => document.querySelector('slicc-app').model.vault?.availability() === 'ready'
  );
  assert.equal(await page.evaluate(() => globalThis.sliccSecretApprovals), undefined);

  await run(page, 'clear; V=$(sealed ask TIDE_TOKEN --reveal); echo "GOT-$V-$?"');
  const [entered] = await listed(page, 1);
  assert.deepEqual(
    [entered.mode, entered.requester.kind, entered.requester.where, entered.process.exe],
    ['enter', 'user', 'a terminal', '/usr/bin/sealed']
  );
  await waitFor(
    'spectrum’s dialog loading the vault’s frame for the request',
    () => fake.log.filter((entry) => entry.role === 'value'),
    (log) => log.some((entry) => entry.op === 'value' && entry.request === entered.id)
  );
  fake.set({ typed: { request: entered.id, value: 'tide-e2e-value-91ab' } });
  await answered(page, 'GOT-tide-e2e-value-91ab-0');
  await listed(page, 0);

  await run(page, 'clear; sealed ask TIDE_TOKEN --reveal; echo "DENIED-$?"');
  const [revealing] = await listed(page, 1);
  assert.equal(revealing.mode, 'reveal');
  await waitFor(
    `the secret dialog open for ${revealing.id}`,
    () => settled(page),
    (state) =>
      state.dialogs.some(
        (dialog) => dialog.approval === revealing.id && !dialog.gone && dialog.open !== false
      )
  );
  await denySecret(page, revealing.id);
  await answered(page, 'DENIED-1');

  await run(page, 'clear; sealed ask TIDE_TOKEN; echo "RESTING-$?"');
  await shows(page, 'RESTING-3');
  assert.match(await screen(page), /another request was just dismissed/);
  assert.ok(!page.console.some((line) => line.includes('tide-e2e-value-91ab')));
  assert.deepEqual(page.errors, []);
});

test('^C in the terminal withdraws the sealed ask its program was waiting on: the vault cancels only that request as withdrawn, its dialog and frame go, nothing is sealed or returned, and another session’s pending ask stays until its own Deny', async (t) => {
  const fake = await startFakeVault({ secrets: [] });
  t.after(() => fake.close());
  const page = await chrome.page(t);
  await page.init(
    `() => { if (location.origin === ${JSON.stringify(new URL(chrome.url).origin)}) { localStorage.setItem('slicc-os.vault-origin', ${JSON.stringify(fake.origin)}); globalThis.sliccKernelDebug = true; } }`
  );
  await boot(page);
  await page.until(
    () => document.querySelector('slicc-app').model.vault?.availability() === 'ready'
  );
  await page.evaluate(() => {
    globalThis.ended = [];
    document
      .querySelector('slicc-app')
      .model.approvals.on('ended', (event) => globalThis.ended.push(event));
  });

  await run(page, 'clear; sealed ask REEF_TOKEN');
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
    ['REEF_TOKEN', 'enter', 'user', 'a terminal', '/usr/bin/sealed', ['ask', 'REEF_TOKEN']]
  );
  await waitFor(
    `spectrum’s dialog for ${own.id} with the vault’s frame loaded for it`,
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

  await page.until(() => typeof globalThis.sliccKernelClient === 'function');
  await page.evaluate(
    (tag) => {
      globalThis.independent = null;
      void (async () => {
        const client = await globalThis.sliccKernelClient();
        try {
          globalThis.independent = await client.run(['sealed', 'ask', 'HARBOR_TOKEN'], {
            user: 'cone',
            tag,
          });
        } catch (error) {
          globalThis.independent = { error: error.message };
        } finally {
          await client.close();
        }
      })();
    },
    [AGENT, 'slicc-taint:guest-1']
  );
  const both = await waitFor(
    `an agent’s ask listed next to ${own.id}`,
    () => secrets(page),
    (list) => list.length === 2
  );
  const other = both.find((item) => item.id !== own.id);
  assert.deepEqual(
    [other.name, other.requester],
    ['HARBOR_TOKEN', { kind: 'agent', name: 'a guest’s run on cone' }]
  );
  assert.deepEqual(
    (await onScreen(page)).dialogs.map((dialog) => dialog.approval),
    [own.id]
  );
  const asked = await waitFor(
    'both asks in the vault’s log',
    () =>
      fake.log
        .filter((entry) => entry.role === 'page' && entry.op === 'ask')
        .map(({ name, requester }) => [name, requester.name, requester.where]),
    (list) => list.length === 2
  );
  assert.deepEqual(asked, [
    ['REEF_TOKEN', 'root', 'a terminal'],
    ['HARBOR_TOKEN', 'a guest’s run on cone', undefined],
  ]);
  assert.deepEqual(cancels(fake), []);

  await page.evaluate(() => {
    const { dock } = document.querySelector('slicc-app');
    const id = dock.api.panels
      .map((panel) => panel.id)
      .findLast((panel) => panel.startsWith('terminal:'));
    dock.content(id).screen.send('\u0003');
  });

  await waitFor(
    `the vault’s cancel of ${own.id}`,
    () => cancels(fake),
    (list) => list.some((entry) => entry.request === own.id)
  );
  assert.deepEqual(cancels(fake), [{ request: own.id, reason: 'withdrawn' }]);
  const left = await waitFor(
    `${own.id} gone from the approvals`,
    () => secrets(page),
    (list) => !list.some((item) => item.id === own.id)
  );
  assert.deepEqual(
    left.map((item) => item.id),
    [other.id]
  );
  await waitFor(
    `${own.id} ending`,
    () => page.evaluate(() => globalThis.ended),
    (ended) => ended.length > 0
  );
  assert.deepEqual(await page.evaluate(() => globalThis.ended), [
    { id: own.id, reason: 'withdrawn' },
  ]);
  await waitFor(
    `no dialog or frame left for ${own.id}`,
    () => onScreen(page),
    (state) =>
      !state.frames.includes(own.id) && !state.dialogs.some((dialog) => dialog.approval === own.id)
  );
  assert.deepEqual(
    fake.log.filter(
      (entry) => entry.role === 'value' && ['sealed', 'allowed', 'entered'].includes(entry.op)
    ),
    []
  );
  assert.deepEqual(await page.evaluate(() => globalThis.independent), null);
  assert.deepEqual(cancels(fake), [{ request: own.id, reason: 'withdrawn' }]);

  await denySecret(page, other.id);
  const denied = await waitFor(
    `the agent’s sealed ask for ${other.id} exiting after its Deny`,
    () => page.evaluate(() => globalThis.independent),
    (result) => result !== null
  );
  assert.deepEqual([denied.status, denied.stdout], [1, '']);
  assert.match(denied.stderr, /HARBOR_TOKEN: cancelled/);
  const ends = await waitFor(
    `the vault’s cancel of ${other.id}`,
    () => cancels(fake),
    (list) => list.some((entry) => entry.request === other.id)
  );
  assert.deepEqual(ends, [
    { request: own.id, reason: 'withdrawn' },
    { request: other.id, reason: null },
  ]);

  await dismissElsewhere(page);
  await focusTerminal(page);
  await waitFor(
    'focus in the terminal once no secret dialog is left',
    () => settled(page),
    (state) => state.inTerminal
  );
  await run(page, 'echo "WITHDRAWN-$?"');
  await shows(page, 'WITHDRAWN-130');
  assert.doesNotMatch(await screen(page), /fnox_proxy_/);
  assert.deepEqual(
    (fake.state.records ?? []).map((record) => record.name),
    []
  );
  assert.deepEqual(await page.evaluate(() => globalThis.ended), [
    { id: own.id, reason: 'withdrawn' },
  ]);
  assert.deepEqual(page.errors, []);
});
