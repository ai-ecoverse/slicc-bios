import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { boot, prompt, run, screen, shows } from './bios.mjs';
import { launch } from './chrome.mjs';
import { startFakeVault } from './fake-vault.mjs';

const chrome = await launch({ vault: false });
after(() => chrome.close());

const AGENT = '{"kind":"agent","agentId":"cone:cone"}';

const secrets = (page) =>
  page.evaluate(() =>
    document
      .querySelector('slicc-app')
      .model.approvals.list()
      .filter((item) => item.kind === 'secret')
  );

async function waitFor(label, read, ok, ms = 30000) {
  const deadline = Date.now() + ms;
  let seen = await read();
  while (!ok(seen)) {
    if (Date.now() >= deadline)
      throw new Error(`${label}: not within ${ms} ms; last saw ${JSON.stringify(seen)}`);
    await new Promise((resolve) => setTimeout(resolve, 50));
    seen = await read();
  }
  return seen;
}

const listed = (page, count) =>
  waitFor(
    `${count} secret approvals listed`,
    () => secrets(page),
    (list) => list.length === count
  );

async function pointerClick(page, box) {
  for (const type of ['mousePressed', 'mouseReleased']) {
    await page.send('Input.dispatchMouseEvent', {
      type,
      x: box.x,
      y: box.y,
      button: 'left',
      clickCount: 1,
    });
  }
}

const settled = (page) =>
  page.evaluate(() => {
    const { dock } = document.querySelector('slicc-app');
    const id = dock.api.panels
      .map((panel) => panel.id)
      .findLast((panel) => panel.startsWith('terminal:'));
    const terminal = dock.content(id).screen;
    const frames = [];
    const dialogs = [];
    const walk = (root) => {
      for (const element of root.querySelectorAll('*')) {
        if (element.localName === 'iframe' && element.dataset.vault === 'value')
          frames.push(element);
        if (element.localName === 'dialog' && element.dataset.kind === 'secret') {
          dialogs.push({
            approval: element.dataset.approval ?? null,
            gone: element.dataset.gone || null,
            open: element.open,
          });
        }
        if (element.shadowRoot) walk(element.shadowRoot);
      }
    };
    walk(document);
    let active = document.activeElement;
    while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement;
    const describe = (element) => {
      if (!element || element === document || element.nodeType !== 1) return null;
      const data = {};
      for (const attribute of element.attributes ?? []) {
        if (attribute.name.startsWith('data-')) data[attribute.name] = attribute.value;
      }
      return {
        tag: element.localName,
        id: element.id || null,
        ariaLabel: element.getAttribute('aria-label'),
        data,
      };
    };
    const chain = [];
    let node = active;
    let inTerminal = false;
    while (node) {
      if (node === terminal) inTerminal = true;
      if (chain.length < 4) {
        const step = describe(node);
        if (step) chain.push(step);
      }
      if (node === terminal) break;
      if (chain.length >= 4 && inTerminal) break;
      const next = node.parentNode ?? node.host ?? null;
      if (chain.length >= 4) {
        let rest = next;
        while (rest) {
          if (rest === terminal) inTerminal = true;
          rest = rest.parentNode ?? rest.host ?? null;
        }
        break;
      }
      node = next;
    }
    return {
      frames: frames.length,
      dialogs,
      focus: describe(active),
      chain,
      inTerminal,
    };
  });

const controlBox = (page, { approval, action, gone }) =>
  page.evaluate(
    ({ approval, action, gone }) => {
      const walk = (root) => {
        for (const element of root.querySelectorAll('*')) {
          if (
            element.localName === 'dialog' &&
            element.dataset.kind === 'secret' &&
            (!approval || element.dataset.approval === approval) &&
            (gone === undefined || (element.dataset.gone || null) === gone)
          ) {
            const control = element.querySelector(`[data-action="${action}"]`);
            if (control) {
              const rect = control.getBoundingClientRect();
              if (rect.width > 0 && rect.height > 0)
                return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
            }
          }
          if (element.shadowRoot) {
            const found = walk(element.shadowRoot);
            if (found) return found;
          }
        }
        return null;
      };
      return walk(document);
    },
    { approval, action, gone }
  );

async function denySecret(page, id) {
  await waitFor(
    `the secret dialog’s Deny for ${id}`,
    async () => {
      const list = await secrets(page);
      if (!list.some((item) => item.id === id)) return { listed: false, deny: null };
      const deny = await controlBox(page, { approval: id, action: 'deny' });
      if (deny) await pointerClick(page, deny);
      return { listed: true, deny };
    },
    (state) => !state.listed
  );
}

async function dismissElsewhere(page) {
  await waitFor(
    'no secret dialog left (Close/Escape if Answered elsewhere)',
    async () => {
      const state = await settled(page);
      if (state.dialogs.length === 0 && state.frames === 0) return state;
      const elsewhere = state.dialogs.find((dialog) => dialog.gone === 'elsewhere');
      if (elsewhere) {
        const close = await controlBox(page, {
          approval: elsewhere.approval,
          action: 'close',
          gone: 'elsewhere',
        });
        if (close) await pointerClick(page, close);
        else await page.press('Escape');
      }
      return state;
    },
    (state) => state.dialogs.length === 0 && state.frames === 0
  );
}

async function focusTerminal(page) {
  const box = await page.evaluate(() => {
    const { dock } = document.querySelector('slicc-app');
    const id = dock.api.panels
      .map((panel) => panel.id)
      .findLast((panel) => panel.startsWith('terminal:'));
    dock.api.getPanel(id)?.api.setActive();
    const rect = dock.content(id).screen.getBoundingClientRect();
    return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
  });
  await pointerClick(page, box);
}

async function answered(page, marker) {
  await shows(page, marker);
  await waitFor(
    `the prompt after ${marker}`,
    () => screen(page),
    (text) => text.slice(text.lastIndexOf(marker)).includes(prompt.trim())
  );
  await dismissElsewhere(page);
  await focusTerminal(page);
  await waitFor(
    `focus in the terminal after ${marker}`,
    () => settled(page),
    (state) => state.inTerminal
  );
}

const onScreen = (page) =>
  page.evaluate(() => {
    const dialogs = [];
    const frames = [];
    const walk = (root) => {
      for (const element of root.querySelectorAll('*')) {
        if (element.localName === 'dialog' && element.dataset.kind === 'secret') {
          dialogs.push({
            approval: element.dataset.approval ?? null,
            gone: element.dataset.gone || null,
            open: element.open,
          });
        }
        if (
          element.localName === 'slicc-vault-value' &&
          element.shadowRoot?.querySelector('iframe[data-vault="value"]')
        )
          frames.push(String(element.request));
        if (element.shadowRoot) walk(element.shadowRoot);
      }
    };
    walk(document);
    return { dialogs, frames };
  });

const cancels = (fake) =>
  fake.log
    .filter((entry) => entry.role === 'page' && entry.op === 'cancelled')
    .map(({ request, reason }) => ({ request, reason }));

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
  await page.evaluate((tag) => {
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
  }, AGENT);
  const both = await waitFor(
    `an agent’s ask listed next to ${own.id}`,
    () => secrets(page),
    (list) => list.length === 2
  );
  const other = both.find((item) => item.id !== own.id);
  assert.deepEqual(
    [other.name, other.requester.kind, other.requester.where],
    ['HARBOR_TOKEN', 'agent', 'cone']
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
        .map((entry) => [entry.name, entry.requester.where]),
    (list) => list.length === 2
  );
  assert.deepEqual(asked, [
    ['REEF_TOKEN', 'a terminal'],
    ['HARBOR_TOKEN', 'cone'],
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
