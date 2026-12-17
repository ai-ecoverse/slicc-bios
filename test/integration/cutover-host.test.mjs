import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  CLOSE_OTHERS,
  chosen,
  describe,
  FACTS,
  prompter,
  storageLabel,
} from '../../src/seed/cutover.js';
import { fakeDocument, flush } from './cutover-host-fixture.mjs';

test('each kernel state maps onto one prompt: its storage, its words, and only the actions it allows', () => {
  const scope = { key: 'opfs:root', label: 'seven’s files on seven.sliccy.ai' };
  const required = describe({ scope, reason: 'cutover-required', retryable: false }, 'x');
  assert.equal(required.reason, 'cutover-required');
  assert.equal(required.scope, 'Storage: seven’s files on seven.sliccy.ai');
  assert.match(required.steps[0], /close all other SLICC tabs and workers using this storage/);
  assert.deepEqual(required.facts, FACTS);
  assert.deepEqual(
    required.actions.map(({ choice }) => choice),
    ['cancel', 'confirm']
  );
  const close = describe({ scope, reason: 'close-other-tabs', retryable: true }, 'x');
  assert.equal(close.lead, CLOSE_OTHERS);
  assert.equal(
    CLOSE_OTHERS,
    'Close all other SLICC tabs and workers using this storage, then retry.'
  );
  assert.deepEqual(close.facts, FACTS);
  assert.deepEqual(
    close.actions.map(({ choice, label }) => [choice, label]),
    [
      ['cancel', 'Cancel'],
      ['retry', 'Retry'],
    ]
  );
  const unavailable = describe({ scope, reason: 'cutover-unavailable', retryable: false }, 'x');
  assert.match(unavailable.lead, /can’t make sure that nothing else is writing/);
  assert.match(unavailable.lead, /Retrying won’t change that/);
  assert.deepEqual(
    unavailable.actions.map(({ choice }) => choice),
    ['cancel']
  );
  const ambiguous = describe({ scope, reason: 'ambiguous-legacy-rename', retryable: false }, 'x');
  assert.match(ambiguous.lead, /won’t merge, delete, overwrite or hide either folder/);
  assert.match(ambiguous.lead, /Each may hold the only copy of some files/);
  assert.doesNotMatch(unavailable.steps.join(' '), /can still open/);
  assert.match(required.lead, /won’t convert this storage unless you choose Update storage/);
  assert.match(ambiguous.steps.join(' '), /export to separate storage, each verified on its own/);
  assert.deepEqual(
    ambiguous.actions.map(({ choice }) => choice),
    ['cancel']
  );
  assert.deepEqual(ambiguous.facts, []);
  const stale = describe({ scope, reason: 'close-other-tabs', retryable: false }, 'x');
  assert.equal(stale.reason, 'cutover-unavailable');
  assert.deepEqual(
    stale.actions.map(({ choice }) => choice),
    ['cancel']
  );
  for (const notice of [
    { scope, reason: 'force-it' },
    { scope, reason: 'toString' },
  ]) {
    const blocked = describe(notice, 'seven.sliccy.ai');
    assert.equal(blocked.reason, 'blocked');
    assert.deepEqual(
      blocked.actions.map(({ choice }) => choice),
      ['cancel']
    );
  }
  for (const notice of [
    null,
    { reason: 'cutover-required' },
    { scope: { key: '' }, reason: 'close-other-tabs', retryable: true },
    { scope: { label: 'a guess' }, reason: 'cutover-required' },
  ]) {
    const unscoped = describe(notice, 'seven.sliccy.ai');
    assert.equal(unscoped.reason, 'unscoped');
    assert.equal(unscoped.scope, '');
    assert.match(unscoped.lead, /didn’t say which storage/);
    assert.deepEqual(
      unscoped.actions.map(({ choice }) => choice),
      ['cancel']
    );
  }
  assert.equal(
    storageLabel({ key: 'k' }, 'seven.sliccy.ai'),
    'SLICC’s files in this browser (seven.sliccy.ai)'
  );
  assert.equal(storageLabel({ key: 'k', label: '  ' }, 'h'), 'SLICC’s files in this browser (h)');
  assert.equal(storageLabel(undefined), 'SLICC’s files in this browser ()');
  assert.equal(chosen(close, 'retry'), 'retry');
  assert.equal(chosen(close, 'confirm'), 'cancel');
  assert.equal(chosen(unavailable, 'retry'), 'cancel');
  assert.equal(chosen(required, 'force'), 'cancel');
});

test('the prompt is a modal in spectrum’s theme, focuses Cancel, and answers only on a click, Escape or the page going away', async () => {
  const page = fakeDocument();
  const prompt = prompter({ app: page.app });
  const view = describe({ scope: { key: 'k' }, reason: 'close-other-tabs', retryable: true }, 'h');
  let answered = null;
  const asked = prompt.ask(view).then((choice) => {
    answered = choice;
  });
  await flush();
  const [host] = page.find((node) => node.dataset.cutover !== undefined);
  assert.equal(host.parent, page.theme);
  assert.equal(host.dataset.cutover, 'close-other-tabs');
  const [dialog] = page.dialogs();
  assert.equal(dialog.open, true);
  assert.equal(dialog.getAttribute('role'), 'alertdialog');
  assert.match(
    dialog.textContent,
    /Close all other SLICC tabs and workers using this storage, then retry\./
  );
  assert.match(dialog.textContent, /Storage: SLICC’s files in this browser \(h\)/);
  for (const fact of FACTS) assert.ok(dialog.textContent.includes(fact));
  assert.equal(page.button('cancel').focused, true);
  assert.equal(page.button('retry').getAttribute('variant'), 'accent');
  assert.equal(answered, null);
  page.button('retry').click();
  await asked;
  assert.equal(answered, 'retry');
  assert.equal(host.dataset.cutover, 'working');
  assert.deepEqual(page.buttons(), []);
  assert.match(dialog.textContent, /Keep this tab open/);
  assert.equal(dialog.dispatch('cancel').defaultPrevented, true);
  assert.equal(dialog.open, true);
  const escaped = prompt.ask(view);
  assert.equal(dialog.dispatch('cancel').defaultPrevented, true);
  assert.equal(await escaped, 'cancel');
  assert.equal(page.dialogs().length, 0);
  const leaving = new AbortController();
  const left = prompt.ask(
    describe({ reason: 'cutover-required', scope: { key: 'k' } }, 'h'),
    leaving.signal
  );
  await flush();
  assert.equal(page.dialogs().length, 1);
  leaving.abort();
  assert.equal(await left, 'cancel');
  assert.equal(page.dialogs().length, 0);
  assert.equal(await prompt.ask(view, AbortSignal.abort()), 'cancel');
  const first = prompt.ask(view);
  const oldRetry = page.button('retry');
  const next = prompt.ask(view);
  assert.equal(await first, 'cancel');
  oldRetry.click();
  assert.equal(
    page.button('retry')?.isConnected,
    true,
    'a stale click did not answer the new prompt'
  );
  const second = prompt.ask(describe({ reason: 'ambiguous-legacy-rename' }, 'h'));
  assert.equal(await next, 'cancel');
  assert.deepEqual(
    page.buttons().map((button) => button.dataset.choice),
    ['cancel']
  );
  page.button('cancel').click();
  assert.equal(await second, 'cancel');
  prompt.close();
  assert.equal(page.dialogs().length, 0);
});

test('without the app the prompt mounts in the body', async () => {
  const page = fakeDocument();
  const prompt = prompter({ app: { ownerDocument: page.doc } });
  const asked = prompt.ask(describe({ reason: 'cutover-unavailable' }, 'h'));
  const [host] = page.find((node) => node.dataset.cutover !== undefined);
  assert.equal(host.parent, page.doc.body);
  page.button('cancel').click();
  assert.equal(await asked, 'cancel');
});
