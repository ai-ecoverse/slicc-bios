import assert from 'node:assert/strict';
import { test } from 'node:test';
import { boot, pressDeep, run, screen, shows } from './bios.mjs';
import { startFakeVault } from './fake-vault.mjs';
import { GATE_CURL, GATE_OPEN, startGate } from './gate.mjs';
import { ASK, cancels, chrome, SUDO, waitFor } from './secret-ask-e2e-fixture.mjs';

const approvalsOf = (page) =>
  page.evaluate(() => document.querySelector('slicc-app').model.approvals.list());

const opened = (page) =>
  page.evaluate(() => {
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
    return open.map((dialog) => {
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
        modal: dialog.matches(':modal'),
        deny: !!hit && (inside(deny, hit) || inside(hit, deny)),
        text: dialog.textContent.replace(/\s+/g, ' ').trim(),
      };
    });
  });

const framed = (fake, id) =>
  fake.log.some((entry) => entry.role === 'value' && entry.op === 'value' && entry.request === id);

const MORE = /\d+ more requests? (is|are) waiting/;

async function oneOpen(page, fake, request, item, label, ok = () => true) {
  const state = await waitFor(
    label,
    async () => ({
      open: await opened(page),
      framed: item.kind !== 'secret' || framed(fake, item.id),
    }),
    (seen) =>
      seen.framed &&
      seen.open.length === 1 &&
      seen.open[0].approval === item.id &&
      seen.open[0].modal &&
      seen.open[0].deny &&
      ok(seen.open[0])
  );
  const [shown] = state.open;
  assert.ok(request.shown(shown.text), `${label}: ${shown.text}`);
  return shown;
}

const exitOf = (text, mark) => text.match(new RegExp(`${mark}-(\\d+)\\.`))?.[1] ?? null;

async function bothAsked(t, first, second) {
  const fake = await startFakeVault({ secrets: [] });
  t.after(() => fake.close());
  const gate = await startGate();
  t.after(() => gate.close());
  const page = await chrome.page(t);
  await page.init(
    `() => { if (location.origin === ${JSON.stringify(new URL(chrome.url).origin)}) localStorage.setItem('slicc-os.vault-origin', ${JSON.stringify(fake.origin)}); }`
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
  const ask = first === ASK ? 'first' : 'second';

  await run(
    page,
    `clear; { ${first.line}; echo "${first.mark}-$?."; } & G=$(curl -s --max-time ${GATE_CURL} ${gate.url}); if [ "$G" = ${GATE_OPEN} ]; then ${second.line}; echo "${second.mark}-$?."; else echo "GATE-""SHUT."; fi; wait; echo "BOTH-""DONE."`
  );
  const alone = await waitFor(
    `${first.says} listed`,
    () => approvalsOf(page),
    (list) => list.length > 0
  );
  assert.equal(alone.length, 1, JSON.stringify(alone));
  const [one] = alone;
  first.check(one);
  assert.equal(
    await waitFor('the terminal’s gate request held', gate.arrived, (count) => count > 0),
    1
  );
  const before = await oneOpen(
    page,
    fake,
    first,
    one,
    `${first.says} (${one.id}) the one dialog open, with its Deny under the pointer, before the gate opens`
  );
  assert.doesNotMatch(before.text, MORE);
  assert.deepEqual(
    (await approvalsOf(page)).map((item) => item.id),
    [one.id]
  );
  const waited = await screen(page);
  assert.deepEqual([exitOf(waited, first.mark), exitOf(waited, second.mark)], [null, null]);
  assert.doesNotMatch(waited, /GATE-SHUT\./);

  gate.open();
  const both = await waitFor(
    `${second.says} listed next to ${one.id}`,
    () => approvalsOf(page),
    (list) => list.length > 1
  );
  assert.equal(both.length, 2, JSON.stringify(both));
  const two = both.find((item) => item.id !== one.id);
  second.check(two);
  assert.deepEqual(
    both.map((item) => item.kind),
    ['sudo', 'secret']
  );
  await oneOpen(
    page,
    fake,
    first,
    one,
    `${one.id} still the one dialog open, with its Deny under the pointer, saying another request is waiting`,
    (dialog) => /(^|\D)1 more request is waiting\./.test(dialog.text)
  );
  const pending = await screen(page);
  assert.deepEqual([exitOf(pending, first.mark), exitOf(pending, second.mark)], [null, null]);
  assert.deepEqual(cancels(fake), []);
  assert.deepEqual(await page.evaluate(() => globalThis.ended), []);

  await pressDeep(page, `dialog[data-approval="${one.id}"] [data-action="deny"]`);
  const denied = await waitFor(
    `the exit of ${first.says} on the terminal after the Deny of ${one.id}`,
    () => screen(page),
    (text) => exitOf(text, first.mark) !== null
  );
  assert.equal(exitOf(denied, first.mark), '1');
  assert.equal(exitOf(denied, second.mark), null);
  const left = await waitFor(
    `${one.id} gone from the approvals`,
    () => approvalsOf(page),
    (list) => !list.some((item) => item.id === one.id)
  );
  assert.deepEqual(
    left.map((item) => item.id),
    [two.id]
  );
  assert.deepEqual(cancels(fake), ask === 'first' ? [{ request: one.id, reason: null }] : []);
  assert.deepEqual(await page.evaluate(() => globalThis.ended), []);

  const next = await oneOpen(
    page,
    fake,
    second,
    two,
    `${second.says} (${two.id}), still waiting, then the one dialog open, with its Deny under the pointer`
  );
  assert.doesNotMatch(next.text, MORE);
  assert.equal(exitOf(await screen(page), second.mark), null);
  assert.deepEqual(
    (await approvalsOf(page)).map((item) => item.id),
    [two.id]
  );

  await pressDeep(page, `dialog[data-approval="${two.id}"] [data-action="deny"]`);
  const last = await waitFor(
    `the exit of ${second.says} on the terminal after the Deny of ${two.id}`,
    () => screen(page),
    (text) => exitOf(text, second.mark) !== null
  );
  assert.equal(exitOf(last, second.mark), '1');
  await shows(page, 'BOTH-DONE.');
  const done = await screen(page);
  assert.doesNotMatch(done, /GATE-SHUT\./);
  assert.match(done, /sealed: REEF_TOKEN: cancelled/);
  await waitFor(
    'no approvals left',
    () => approvalsOf(page),
    (list) => list.length === 0
  );
  await waitFor(
    'no dialog left open',
    () => opened(page),
    (list) => list.length === 0
  );
  const asked = ask === 'first' ? one : two;
  assert.deepEqual(cancels(fake), [{ request: asked.id, reason: null }]);
  assert.deepEqual(
    fake.log.filter(
      (entry) => entry.role === 'value' && ['sealed', 'allowed', 'entered'].includes(entry.op)
    ),
    []
  );
  assert.deepEqual(
    (fake.state.records ?? []).map((record) => record.name),
    []
  );
  assert.deepEqual(await page.evaluate(() => globalThis.ended), []);
  assert.equal(gate.arrived(), 1);
  assert.deepEqual(page.errors, []);
}

test('with bios’s own sudo request waiting, a terminal’s secret ask the test gate lets in after its dialog shows: the sudo request stays the one dialog open, saying 1 more request is waiting, its Deny ends only it, and the ask, still waiting, is then the dialog shown until its own Deny', async (t) => {
  await bothAsked(t, SUDO, ASK);
});

test('with a terminal’s secret ask waiting, bios’s own sudo request the test gate lets in after its dialog shows: the ask stays the one dialog open, though the list has the sudo request first, saying 1 more request is waiting, its Deny ends only it, and the sudo request, still waiting, is then the dialog shown until its own Deny', async (t) => {
  await bothAsked(t, ASK, SUDO);
});
