import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { agentState, agentUp, eventually, pressDeep, ready, run, screen, shows } from './bios.mjs';
import { launch } from './chrome.mjs';
import { GATE_CURL, GATE_OPEN, startGate } from './gate.mjs';

const chrome = await launch({ agent: true, timeout: 60000 });
after(() => chrome.close());

function seen() {
  const app = document.querySelector('slicc-app');
  const list = app.model.approvals.list().map((item) => ({
    id: item.id,
    kind: item.kind,
    requester: item.requester,
    ...(item.kind === 'sudo'
      ? {
          command: item.command,
          target: item.target ?? null,
          judge: {
            judging: item.judging === true,
            verdict: 'verdict' in item,
            error: item.verdictError ?? null,
          },
        }
      : {}),
    ...(item.kind === 'secret'
      ? { name: item.name, mode: item.mode, exe: item.process?.exe, argv: item.process?.argv }
      : {}),
  }));
  const open = [];
  const walk = (root) => {
    for (const element of root.querySelectorAll('*')) {
      if (element.localName === 'dialog' && element.open && element.dataset.approval)
        open.push(element);
      if (element.shadowRoot) walk(element.shadowRoot);
    }
  };
  walk(document);
  const inside = (outer, node) => {
    for (let at = node; at; at = at.parentNode ?? at.host) if (at === outer) return true;
    return false;
  };
  const dialogs = open.map((dialog) => {
    const deny = dialog.querySelector('[data-action="deny"]');
    const box = deny?.getBoundingClientRect();
    let hit = null;
    if (box && box.width > 0 && box.height > 0) {
      const x = box.x + box.width / 2;
      const y = box.y + box.height / 2;
      hit = document.elementFromPoint(x, y);
      while (hit?.shadowRoot) {
        const inner = hit.shadowRoot.elementFromPoint(x, y);
        if (!inner || inner === hit) break;
        hit = inner;
      }
    }
    return {
      approval: dialog.dataset.approval,
      kind: dialog.dataset.kind ?? null,
      gone: dialog.dataset.gone ?? null,
      modal: dialog.matches(':modal'),
      deny: !!hit && (inside(deny, hit) || inside(hit, deny)),
      more:
        dialog.textContent
          .replace(/\s+/g, ' ')
          .match(/\d+ more requests? (?:is|are) waiting\./)?.[0] ?? null,
    };
  });
  const { dock } = app;
  const terminal = dock.api.panels
    .map((panel) => panel.id)
    .findLast((id) => id.startsWith('terminal:'));
  const text = dock.content(terminal)?.screen?.textContent ?? '';
  return {
    list,
    dialogs,
    exits: {
      sudo: text.match(/SUDO-(\d+)\./)?.[1] ?? null,
      ask: text.match(/ASK-(\d+)\./)?.[1] ?? null,
    },
    shut: text.includes('GATE-SHUT.'),
    ended: globalThis.agentAskEnded ?? null,
    tail: text.slice(-300),
  };
}

async function until(page, label, ms, wanted, ...args) {
  const check = new Function(
    '...args',
    `const now = (${seen})(); globalThis.agentAskSeen = now; return (${wanted})(now, ...args) ? now : null;`
  );
  try {
    return await page.within(ms, check, ...args);
  } catch (error) {
    if (error.fatal) throw error;
    const last = await page
      .evaluate(() => globalThis.agentAskSeen ?? null)
      .catch((failed) => failed.message);
    throw new Error(
      `${label}: not within ${ms} ms; last saw ${JSON.stringify(last)}\n${await agentState(page)}`
    );
  }
}

const cancels = (fake) =>
  fake.log
    .filter((entry) => entry.role === 'page' && entry.op === 'cancelled')
    .map(({ request, reason }) => ({ request, reason }));

const sudoers = (page) =>
  page.evaluate(async () => {
    let dir = await navigator.storage.getDirectory();
    try {
      for (const part of ['etc', 'sudoers.d']) dir = await dir.getDirectoryHandle(part);
      return await (await (await dir.getFileHandle('cone')).getFile()).text();
    } catch {
      return '';
    }
  });

const one = (now, id) =>
  now.dialogs.length === 1 &&
  now.dialogs[0].approval === id &&
  now.dialogs[0].modal &&
  now.dialogs[0].deny;

test('with the agent running, a terminal’s sudo request the agent holds for the owner, then a secret ask the test gate lets in once that dialog’s Deny is under the pointer: both are listed under their own ids, the sudo request stays the one dialog open, saying 1 more request is waiting, its Deny ends only it, and the ask, still waiting under its id, is then the dialog shown until its own Deny', {
  timeout: 35 * 60 * 1000,
}, async (t) => {
  const fake = chrome.vault;
  const gate = await startGate();
  t.after(() => gate.close());
  const page = await chrome.page(t);
  await page.goto(`/#${new URLSearchParams({ users: 'enforce' })}`);
  await ready(page, ['slicc:/home# ']);
  await agentUp(page);
  await page.until(
    () => document.querySelector('slicc-app').model.vault?.availability() === 'ready'
  );
  await page.evaluate(() => {
    globalThis.agentAskEnded = [];
    document
      .querySelector('slicc-app')
      .model.approvals.on('ended', (event) => globalThis.agentAskEnded.push(event));
  });

  await run(
    page,
    `clear; { sudo -u cone sudo true; echo "SUDO-$?."; } & G=$(curl -s --max-time ${GATE_CURL} ${gate.url}); if [ "$G" = ${GATE_OPEN} ]; then sealed ask REEF_TOKEN; echo "ASK-$?."; else echo "GATE-""SHUT."; fi; wait; echo "BOTH-""DONE."`
  );
  const alone = await until(
    page,
    'the terminal’s sudo request listed, or its program ended first',
    60000,
    (now) => now.list.length > 0 || now.exits.sudo !== null || now.shut
  );
  assert.equal(
    alone.shut,
    false,
    `the gate shut before the sudo request was listed: ${JSON.stringify(alone)}`
  );
  assert.equal(
    alone.exits.sudo,
    null,
    `the sudo request ended before anyone answered it: ${JSON.stringify(alone)}`
  );
  assert.equal(alone.list.length, 1, JSON.stringify(alone.list));
  const [sudo] = alone.list;
  assert.equal(sudo.kind, 'sudo', JSON.stringify(sudo));
  assert.ok(
    sudo.id.startsWith('apr-'),
    `the sudo request is ${sudo.id}, not one the agent holds (apr-…); bios’s own dialog lists bios:…`
  );
  assert.deepEqual(
    [sudo.command, sudo.target, sudo.requester],
    ['/usr/bin/true', 'root', { kind: 'user', name: 'cone', where: 'a terminal' }]
  );
  t.diagnostic(`the agent’s sudo request ${sudo.id}, judge ${JSON.stringify(sudo.judge)}`);

  const before = await until(
    page,
    `${sudo.id} the one dialog open, with its Deny under the pointer, before the gate opens`,
    30000,
    one,
    sudo.id
  );
  assert.equal(before.dialogs[0].more, null, JSON.stringify(before.dialogs));
  assert.deepEqual(
    before.list.map((item) => item.id),
    [sudo.id]
  );
  assert.deepEqual([before.exits.sudo, before.exits.ask, before.shut], [null, null, false]);
  assert.equal(await gate.holding(30000), 1);

  gate.open();
  const both = await until(
    page,
    `a second request listed next to ${sudo.id}, or a program ended`,
    60000,
    (now) => now.list.length > 1 || now.exits.sudo !== null || now.exits.ask !== null || now.shut
  );
  t.diagnostic(
    `listed with both waiting, in the list's order: ${JSON.stringify(both.list.map((item) => item.kind))}`
  );
  assert.deepEqual(
    [both.exits.sudo, both.exits.ask, both.shut],
    [null, null, false],
    JSON.stringify(both)
  );
  assert.equal(both.list.length, 2, JSON.stringify(both.list));
  assert.ok(
    both.list.some((item) => item.id === sudo.id),
    `${sudo.id} isn't listed any more: ${JSON.stringify(both.list)}`
  );
  const ask = both.list.find((item) => item.id !== sudo.id);
  assert.notEqual(ask.id, sudo.id);
  assert.equal(typeof ask.id, 'string');
  assert.deepEqual(
    [ask.kind, ask.name, ask.mode, ask.requester.kind, ask.requester.where, ask.exe],
    ['secret', 'REEF_TOKEN', 'enter', 'user', 'a terminal', '/usr/bin/sealed']
  );
  assert.deepEqual(ask.argv.slice(1), ['ask', 'REEF_TOKEN']);

  const kept = await until(
    page,
    `one dialog open, saying another request is waiting, with ${sudo.id} and ${ask.id} listed`,
    30000,
    (now) => now.dialogs.length === 1 && now.dialogs[0].more !== null
  );
  assert.equal(
    kept.dialogs[0].approval,
    sudo.id,
    `once ${ask.id} arrived the dialog open was ${JSON.stringify(kept.dialogs)}, with ${JSON.stringify(kept.list.map((item) => [item.kind, item.id]))} listed`
  );
  assert.equal(kept.dialogs[0].more, '1 more request is waiting.');
  assert.deepEqual(kept.list.map((item) => item.id).sort(), [sudo.id, ask.id].sort());
  assert.deepEqual([kept.exits.sudo, kept.exits.ask], [null, null]);
  assert.deepEqual(kept.ended, []);
  assert.deepEqual(cancels(fake), []);

  await pressDeep(page, `dialog[data-approval="${sudo.id}"] [data-action="deny"]`);
  const denied = await until(
    page,
    `the exit of the sudo request after the Deny of ${sudo.id}`,
    60000,
    (now) => now.exits.sudo !== null
  );
  assert.deepEqual([denied.exits.sudo, denied.exits.ask], ['1', null]);
  const left = await until(
    page,
    `${sudo.id} gone from the approvals`,
    30000,
    (now, id) => !now.list.some((item) => item.id === id),
    sudo.id
  );
  assert.deepEqual(
    left.list.map((item) => item.id),
    [ask.id]
  );
  assert.equal(left.exits.ask, null);
  assert.equal(
    left.ended.some((event) => event.id === ask.id),
    false,
    JSON.stringify(left.ended)
  );

  const next = await until(
    page,
    `${ask.id}, still waiting, then the one dialog open, with its Deny under the pointer`,
    30000,
    one,
    ask.id
  );
  assert.equal(next.dialogs[0].more, null, JSON.stringify(next.dialogs));
  assert.deepEqual(
    next.list.map((item) => item.id),
    [ask.id]
  );
  assert.equal(next.exits.ask, null);
  assert.deepEqual(cancels(fake), []);

  await pressDeep(page, `dialog[data-approval="${ask.id}"] [data-action="deny"]`);
  await shows(page, 'BOTH-DONE.');
  const done = await until(
    page,
    'no approvals and no dialog left after both Denies',
    30000,
    (now) => now.list.length === 0 && now.dialogs.length === 0
  );
  assert.deepEqual([done.exits.sudo, done.exits.ask, done.shut], ['1', '1', false]);
  assert.match(await screen(page), /sealed: REEF_TOKEN: cancelled/);
  t.diagnostic(`ended events: ${JSON.stringify(done.ended)}`);
  await eventually(() => assert.deepEqual(cancels(fake), [{ request: ask.id, reason: null }]));
  assert.deepEqual(
    fake.log.filter(
      (entry) => entry.role === 'value' && ['sealed', 'allowed', 'entered'].includes(entry.op)
    ),
    []
  );
  assert.equal(
    (fake.state.records ?? []).some((record) => record.name === 'REEF_TOKEN'),
    false
  );
  assert.doesNotMatch(await sudoers(page), /true/);
  assert.equal(gate.arrived(), 1);
  assert.deepEqual(page.errors, []);
});
