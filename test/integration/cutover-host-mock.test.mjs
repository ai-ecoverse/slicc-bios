import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  injected,
  KEPT_BOTH,
  leftAlone,
  MOCK,
  OPT_IN,
  PROTOCOL,
  STOPPED,
  settledBefore,
  storageCutover,
  UNTOUCHED,
  untouched,
} from '../../src/seed/cutover.js';
import { sharing, UNSETTLED, WAITING, WRITERS, writers } from '../../src/seed/writers.js';
import {
  fakeDocument,
  fakeHold,
  fakeLocks,
  fixture,
  flush,
  scopeWith,
} from './cutover-host-fixture.mjs';

test('after a cancel the page says the storage was left alone, and Reload goes back through the BIOS', () => {
  const page = fakeDocument();
  const went = [];
  const box = untouched(page.doc, leftAlone({ reason: 'cutover-required' }, true), () =>
    went.push('bios')
  );
  assert.equal(box.dataset.cutover, 'cancelled');
  assert.equal(box.dataset.refused, '');
  assert.deepEqual(page.doc.body.children, [box]);
  assert.match(box.textContent, /SLICC didn’t open its storage/);
  assert.ok(box.textContent.includes(UNTOUCHED));
  box.all((node) => node.localName === 'button')[0].click();
  assert.deepEqual(went, ['bios']);
  assert.equal(leftAlone({ reason: 'ambiguous-legacy-rename' }, true), KEPT_BOTH);
  assert.equal(leftAlone({ reason: 'ambiguous-legacy-rename' }, false), KEPT_BOTH);
  assert.equal(leftAlone(null, true), UNTOUCHED);
  assert.equal(leftAlone({ reason: 'cutover-required' }, false), STOPPED);
  assert.equal(settledBefore(new DOMException('x', 'AbortError')), true);
  assert.equal(settledBefore(Object.assign(new Error('x'), { code: 'ECUTOVERUNAVAILABLE' })), true);
  assert.equal(settledBefore(new Error('commit state unknown')), false);
  assert.equal(settledBefore(undefined), false);
});

test('the cutover is off unless a test injects the mock kernel: createKernel gets exactly seven’s options and no cutover hook', async () => {
  assert.equal(injected({}), null);
  assert.equal(injected({ [MOCK]: () => {} }), null);
  assert.equal(injected({ ...fixture, sliccKernelDebug: 'yes', [MOCK]: () => {} }), null);
  assert.equal(injected({ ...fixture, sliccKernelDebug: true, [MOCK]: {} }), null);
  const mock = () => {};
  assert.equal(injected({ ...fixture, sliccKernelDebug: true, [MOCK]: mock }), null);
  mock.protocol = 'slicc7-cutover-v1';
  assert.equal(injected({ ...fixture, sliccKernelDebug: true, [MOCK]: mock }), null);
  mock.protocol = PROTOCOL;
  assert.equal(injected({ ...fixture, sliccKernelDebug: true, [MOCK]: mock }), mock);
  assert.equal(injected({ [MOCK]: mock }), null);
  const page = fakeDocument();
  const calls = [];
  const create = storageCutover({ app: page.app, hold: {}, tab: 'me', scope: {} });
  const options = { root: 'root', users: 'off' };
  const kernel = await create(async (given) => {
    calls.push(given);
    return 'kernel';
  }, options);
  assert.equal(kernel, 'kernel');
  assert.equal(calls.length, 1);
  assert.equal(calls[0], options);
  assert.equal('cutover' in calls[0], false);
});

test('even with both debug options and a capable library, a production origin calls only the real kernel without hooks', async () => {
  const library = { CUTOVER_PROTOCOL: PROTOCOL };
  const mock = Object.assign(() => assert.fail('stand-in ran outside the fixture'), {
    protocol: PROTOCOL,
  });
  const options = { root: 'real' };
  for (const origin of [
    'https://seven.sliccy.ai',
    'https://www.sliccy.ai',
    'https://preview.sliccy.ai',
    'http://localhost.invalid:3131',
    'https://127.0.0.1:3131',
  ]) {
    const scope = {
      location: { origin },
      sliccKernelDebug: true,
      [OPT_IN]: PROTOCOL,
      [MOCK]: mock,
    };
    for (const standin of [mock, undefined]) {
      scope[MOCK] = standin;
      assert.equal(
        await storageCutover({ scope, library })(async (actual) => {
          assert.equal(actual, options);
          assert.ok(!('cutover' in actual));
          return 'real';
        }, options),
        'real'
      );
    }
  }
});

test('the storageCutover adapter vetoes a confirmed attempt when only the reset fallback database exists', {
  timeout: 2000,
}, async () => {
  const page = fakeDocument();
  const locks = fakeLocks();
  const mine = locks.client('mine');
  const hold = fakeHold(mine);
  await hold.take();
  const seen = [];
  const where = { key: 'another root' };
  const scope = scopeWith(
    () =>
      async ({ cutover }) => {
        seen.push(await cutover.onBlocked({ scope: where, reason: 'cutover-required' }));
        seen.push((await cutover.acquireManagedWriters(where)).status);
        throw Object.assign(new Error('no admission'), { code: 'ECUTOVERUNAVAILABLE' });
      },
    page,
    mine
  );
  await new Promise((resolve, reject) => {
    const request = scope.indexedDB.open(UNSETTLED);
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      request.result.close();
      resolve();
    };
  });
  assert.equal(scope.localStorage.length, 0);
  const create = storageCutover({
    app: page.app,
    hold,
    tab: 'mine',
    scope,
    drain: () => seen.push('drained'),
  });
  const opening = create(() => assert.fail('unexpected writable boot'), {});
  await flush();
  page.button('confirm').click();
  assert.equal(await opening, null);
  assert.deepEqual(seen, ['confirm', 'unknown']);
  assert.deepEqual(locks.queue, []);
  assert.deepEqual(
    locks.held.map(({ mode }) => mode),
    ['shared']
  );
});

test('with the mock, a confirmed cutover gets a held lease, boots, and leaves no lease or prompt behind', async () => {
  const page = fakeDocument();
  const locks = fakeLocks();
  const mine = locks.client('mine');
  const hold = fakeHold(mine);
  await hold.take();
  const seen = [];
  const mock = (create) => async (options) => {
    const { cutover, ...rest } = options;
    seen.push(
      cutover.protocol,
      await cutover.onBlocked({ scope: { key: 'k' }, reason: 'cutover-required' })
    );
    const lease = await cutover.acquireManagedWriters({ key: 'k' }, new AbortController().signal);
    seen.push(lease.status, locks.held.map(({ mode }) => mode).join());
    return create(rest);
  };
  const scope = scopeWith(mock, page, mine);
  const create = storageCutover({ app: page.app, hold, tab: 'me', scope, wait: 50 });
  const booting = create(async (rest) => ({ kernel: rest }), { root: 'root' });
  await flush();
  assert.equal(typeof scope.listeners.pagehide, 'function');
  assert.match(page.dialogs()[0].textContent, /Update SLICC’s storage\?/);
  assert.match(
    page.dialogs()[0].textContent,
    /SLICC’s files in this browser \(127\.0\.0\.1:38131\)/
  );
  page.button('confirm').click();
  assert.deepEqual(await booting, { kernel: { root: 'root' } });
  assert.deepEqual(seen, [PROTOCOL, 'confirm', 'held', 'exclusive']);
  assert.equal(page.dialogs().length, 0);
  assert.deepEqual(
    locks.held.map(({ mode }) => mode),
    ['shared']
  );
  assert.equal(scope.listeners.pagehide, undefined);
});

test('with the mock, Cancel shows the untouched page, and leaving the page cancels the prompt without claiming the user did', async () => {
  const page = fakeDocument();
  const locks = fakeLocks();
  const mine = locks.client('mine');
  const went = [];
  const mock =
    () =>
    async ({ cutover }) => {
      await cutover.onBlocked({ scope: { key: 'k' }, reason: 'ambiguous-legacy-rename' });
      throw new DOMException('cancelled', 'AbortError');
    };
  const scope = scopeWith(mock, page, mine);
  const create = storageCutover({
    app: page.app,
    hold: fakeHold(mine),
    tab: 'me',
    scope,
    go: () => went.push('bios'),
  });
  const booting = create(async () => 'kernel', {});
  await flush();
  page.button('cancel').click();
  assert.equal(await booting, null);
  assert.ok(page.doc.body.textContent.includes(KEPT_BOTH));
  const again = fakeDocument();
  const leave = scopeWith(mock, again, mine);
  const left = storageCutover({ app: again.app, hold: fakeHold(mine), tab: 'me', scope: leave })(
    async () => 'kernel',
    {}
  );
  await flush();
  leave.listeners.pagehide();
  await assert.rejects(left, { name: 'AbortError' });
  assert.deepEqual(again.dialogs(), []);
  assert.ok(!again.doc.body.textContent.includes(UNTOUCHED));
  const failing = fakeDocument();
  const broken = scopeWith(
    () => async () => {
      throw new Error('the root is unreadable');
    },
    failing,
    mine
  );
  await assert.rejects(
    storageCutover({ app: failing.app, hold: fakeHold(mine), tab: 'me', scope: broken })(
      async () => 'kernel',
      {}
    ),
    /the root is unreadable/
  );
  assert.deepEqual(failing.dialogs(), []);
});

test('the page’s shared writer hold waits behind a cutover, and a browser without Web Locks writes as before', async () => {
  const locks = fakeLocks();
  const cutover = locks.client('cutover');
  let done;
  void cutover.request(
    WRITERS,
    { mode: 'exclusive' },
    () => new Promise((resolve) => (done = resolve))
  );
  await flush();
  const page = writers(locks.client('page'));
  const said = [];
  const taking = page.take((line) => said.push(line));
  assert.equal(page.take(), taking);
  await flush();
  assert.deepEqual(said, [WAITING]);
  done();
  assert.equal(await taking, true);
  page.drop();
  page.drop();
  await flush();
  assert.deepEqual(locks.held, []);
  assert.equal(await writers({}).take(), false);
  assert.equal(await writers(null).take(), false);
  const refusing = { request: () => Promise.reject(new DOMException('no', 'SecurityError')) };
  let wrote = false;
  await assert.rejects(
    async () => {
      await writers(refusing).take();
      wrote = true;
    },
    { name: 'SecurityError' }
  );
  assert.equal(wrote, false);
  const noGrant = { request: (_name, _options, callback) => Promise.resolve(callback(null)) };
  await assert.rejects(writers(noGrant).take(), /not granted/);
  const ran = [];
  assert.equal(
    await sharing(async () => {
      ran.push(locks.held.map(({ mode, name }) => `${name}:${mode}`));
      return 'written';
    }, locks.client('installer')),
    'written'
  );
  assert.deepEqual(ran, [[`${WRITERS}:shared`]]);
  assert.equal(await sharing(async () => 'direct', {}), 'direct');
});
