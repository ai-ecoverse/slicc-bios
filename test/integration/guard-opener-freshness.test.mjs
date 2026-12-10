import assert from 'node:assert/strict';
import { test } from 'node:test';
import { guardProtected, PROTECTED, SIGNIN_HELD } from '../../src/seed/guard.js';
import { explicitlyHeld, flying, hold, isHeld, landed } from '../../src/seed/held.js';
import { flush, plainFrame, protocol } from './guard-ordering-fixture.mjs';

const first = 'https://first-idp.invalid/page';
const second = 'https://second-idp.invalid/page';
const other = 'https://other.invalid/page';
const page = (wire, id, url, openerId) => {
  const entry = wire.target(id, 'page', {
    ...plainFrame(id),
    loaderId: id + ':' + url,
    url,
    securityOrigin: URL.parse(url)?.origin ?? '://',
  });
  Object.assign(entry.info, { openerId, canAccessOpener: true });
  return entry;
};
const move = (entry, url) => {
  entry.info.url = url;
  entry.tree.frame = {
    ...entry.tree.frame,
    loaderId: entry.tree.frame.id + ':' + url,
    url,
    securityOrigin: URL.parse(url)?.origin ?? '://',
  };
};
const attach = (wire, targetId) => wire.send('Target.attachToTarget', { targetId, flatten: true });
function flight(t, id) {
  flying(Date.now, undefined, id);
  t.after(() => landed(id));
}
const denied = (answer, reason = PROTECTED) => {
  assert.equal(answer.error?.message, reason);
  assert.equal(answer.result, undefined);
};
async function setup(t, name, url = other, own = 'https://seven.sliccy.ai') {
  const wire = protocol(t, (raw) => guardProtected(raw, own));
  const parent = page(wire, `${name}-parent`, `${own}/page`);
  denied(await attach(wire, parent.info.targetId));
  const child = page(wire, `${name}-child`, url, parent.info.targetId);
  return { wire, parent, child };
}

async function heldSetup(t, name, url = other) {
  const wire = protocol(t);
  const root = page(wire, `${name}-seven`, 'https://seven.sliccy.ai/page');
  const parent = page(wire, `${name}-parent`, first, root.info.targetId);
  hold(parent.info.targetId);
  denied(await attach(wire, parent.info.targetId), SIGNIN_HELD);
  const child = page(wire, `${name}-child`, url, parent.info.targetId);
  return { wire, parent, child };
}

for (const event of [false, true]) {
  test(`opener freshness learns a held parent's actual origin without discovery: event ${event}`, async (t) => {
    const { wire, parent, child } = await heldSetup(
      t,
      `stale-${event}`,
      `${new URL(second).origin}/popup`
    );
    move(parent, second);
    if (event)
      wire.emit({ method: 'Target.targetInfoChanged', params: { targetInfo: parent.info } });
    const mark = wire.clients().length;
    denied(await attach(wire, child.info.targetId), SIGNIN_HELD);
    assert.equal(isHeld(child.info.targetId), true);
    assert.equal(
      wire
        .clients()
        .slice(mark)
        .some((message) => message.method === 'Target.attachToTarget'),
      false
    );
    await wire.send(
      'Runtime.evaluate',
      { expression: 'window.opener.document.body.textContent' },
      `client-${child.info.targetId}`
    );
    assert.equal(
      wire
        .clients()
        .some(
          (message) => message.params?.expression === 'window.opener.document.body.textContent'
        ),
      false
    );
  });
}

for (const mutate of ['opener', 'child', 'opener hint']) {
  test(`flight admission rechecks the document after a ${mutate} mutation during lookup`, async (t) => {
    const { wire, parent, child } = await setup(t, `mutation-${mutate}`);
    flight(t, mutate);
    let delaying = true;
    wire.hold(
      (message) =>
        delaying &&
        message.method === 'Target.getTargetInfo' &&
        message.params.targetId === parent.info.targetId
    );
    const pending = wire.request('Target.attachToTarget', {
      targetId: child.info.targetId,
      flatten: true,
    });
    await flush();
    const held = wire.held[0];
    assert.ok(held);
    const snapshot = structuredClone(parent.info);
    if (mutate === 'child') move(child, first);
    else if (mutate === 'opener') move(parent, other);
    else parent.info.url = other;
    if (mutate === 'opener hint')
      wire.emit({ method: 'Target.targetInfoChanged', params: { targetInfo: parent.info } });
    delaying = false;
    for (const message of wire.held.slice())
      wire.release(message, { result: { targetInfo: snapshot } });
    const answer = await pending.answer;
    if (mutate === 'opener') assert.equal(answer.error, undefined);
    else denied(answer, SIGNIN_HELD);
    assert.equal(isHeld(child.info.targetId), mutate !== 'opener');
    assert.equal(explicitlyHeld(child.info.targetId), false);
  });
}

test('opener freshness waits for a delayed positive response before forwarding an attach', async (t) => {
  const { wire, parent, child } = await setup(t, 'delayed');
  flight(t, 'delayed');
  move(parent, other);
  let delaying = true;
  wire.hold(
    (message) =>
      delaying &&
      message.method === 'Target.getTargetInfo' &&
      message.params.targetId === parent.info.targetId
  );
  const pending = wire.request('Target.attachToTarget', {
    targetId: child.info.targetId,
    flatten: true,
  });
  await flush();
  assert.equal(
    wire
      .clients()
      .some(
        (message) =>
          message.method === 'Target.attachToTarget' &&
          message.params.targetId === child.info.targetId
      ),
    false
  );
  assert.equal(
    wire.delivered.some((message) => message.id === pending.id),
    false
  );
  delaying = false;
  for (const message of wire.held.slice()) wire.release(message);
  assert.equal((await pending.answer).error, undefined);
});

for (const invalid of [
  'empty',
  'missing URL',
  'missing type',
  'wrong target',
  'protocol error',
  'opener tree empty',
  'opener loader missing',
]) {
  test(`opener freshness fails closed for ${invalid}`, async (t) => {
    const { wire, parent, child } = await setup(t, `invalid-${invalid}`);
    flight(t, invalid);
    wire.hold((message) => {
      if (invalid.startsWith('opener ')) {
        if (message.method !== 'Page.getFrameTree') return false;
        const result =
          invalid === 'opener tree empty'
            ? {}
            : { frameTree: { frame: { ...parent.tree.frame, loaderId: '' } } };
        queueMicrotask(() => wire.release(message, { result }));
        return true;
      }
      if (
        message.method !== 'Target.getTargetInfo' ||
        message.params.targetId !== parent.info.targetId
      )
        return false;
      const info = structuredClone(parent.info);
      if (invalid === 'missing URL') delete info.url;
      if (invalid === 'missing type') delete info.type;
      if (invalid === 'wrong target') info.targetId = 'another-target';
      const payload =
        invalid === 'protocol error'
          ? { error: { code: -32000, message: 'synthetic metadata failure' } }
          : invalid === 'empty'
            ? { result: {} }
            : { result: { targetInfo: info } };
      queueMicrotask(() => wire.release(message, payload));
      return true;
    });
    denied(await attach(wire, child.info.targetId), SIGNIN_HELD);
    assert.equal(explicitlyHeld(child.info.targetId), false);
    landed(invalid);
    wire.hold(() => false);
    assert.equal((await attach(wire, child.info.targetId)).error, undefined);
  });
}

test('opener freshness has a bounded wait for an unanswered opener lookup', async (t) => {
  const { wire, parent, child } = await setup(t, 'unanswered');
  flight(t, 'unanswered');
  t.mock.timers.enable({ apis: ['setTimeout'] });
  wire.hold(
    (message) =>
      message.method === 'Target.getTargetInfo' && message.params.targetId === parent.info.targetId
  );
  const pending = wire.request('Target.attachToTarget', {
    targetId: child.info.targetId,
    flatten: true,
  });
  await flush();
  t.mock.timers.tick(1001);
  await flush();
  denied(await pending.answer, SIGNIN_HELD);
  assert.equal(explicitlyHeld(child.info.targetId), false);
  wire.hold(() => false);
  for (const message of wire.held.slice()) wire.release(message);
});

for (const initial of ['same-origin', 'about:blank', 'about:srcdoc', 'empty']) {
  test(`opener freshness persists a ${initial} observation before back-to-back cross-origin hints`, async (t) => {
    const url = initial === 'same-origin' ? first : initial === 'empty' ? '' : initial;
    const { wire, child } = await heldSetup(t, `hints-${initial}`, url);
    wire.emit({ method: 'Target.targetCreated', params: { targetInfo: child.info } });
    assert.equal(isHeld(child.info.targetId), true);
    move(child, other);
    wire.emit({ method: 'Target.targetInfoChanged', params: { targetInfo: child.info } });
    await flush();
    denied(await attach(wire, child.info.targetId), SIGNIN_HELD);
  });
}

test('opener freshness retains a proven same-origin ordinary hold across navigation and later opener loss', async (t) => {
  const { wire, parent, child } = await heldSetup(t, 'proven-hold', first);
  denied(await attach(wire, child.info.targetId), SIGNIN_HELD);
  await flush();
  assert.equal(isHeld(child.info.targetId), true);
  move(child, other);
  wire.emit({ method: 'Target.targetInfoChanged', params: { targetInfo: child.info } });
  await flush();
  denied(await attach(wire, child.info.targetId), SIGNIN_HELD);
  wire.emit({ method: 'Target.targetDestroyed', params: { targetId: parent.info.targetId } });
  delete child.info.openerId;
  child.info.canAccessOpener = false;
  await flush();
  denied(await attach(wire, child.info.targetId), SIGNIN_HELD);
  assert.equal(isHeld(child.info.targetId), true);
});

for (const url of [
  'blob:https://foreign.invalid/id',
  'ftp://foreign.invalid/page',
  'ws://foreign.invalid/page',
  'wss://foreign.invalid/page',
  'data:text/html,hello',
  'file:///page',
  'filesystem:https://foreign.invalid/temporary/page',
]) {
  test(`opener freshness never waives an opener hold for ${url.split(':')[0]}`, async (t) => {
    const { wire, child } = await heldSetup(t, `scheme-${url}`, url);
    denied(await attach(wire, child.info.targetId), SIGNIN_HELD);
    assert.equal(isHeld(child.info.targetId), true);
  });
}

for (const [name, url, opener, admitted] of [
  ['credentials', 'https://user:pass@idn.invalid:443/child', 'https://idn.invalid/page', false],
  ['default port', 'https://idn.invalid:443/child', 'https://IDN.invalid/page', false],
  ['different port', 'https://idn.invalid:444/child', 'https://idn.invalid/page', true],
  ['IDN', 'https://bücher.invalid/child', 'https://xn--bcher-kva.invalid/page', false],
  ['trailing dot', 'https://idn.invalid./child', 'https://idn.invalid/page', false],
  ['different scheme', 'http://idn.invalid/child', 'https://idn.invalid/page', true],
]) {
  test(`opener freshness compares ${name} through the protocol`, async (t) => {
    const { wire, parent, child } = await setup(t, `tuple-${name}`, url, new URL(opener).origin);
    move(parent, opener);
    const answer = await attach(wire, child.info.targetId);
    if (admitted) {
      assert.equal(answer.error, undefined, JSON.stringify(answer));
      assert.ok(answer.result.sessionId);
    } else denied(answer);
  });
}

test('a formerly protected opener does not reserve an attached ordinary child outside a flight', async (t) => {
  const { wire, parent, child } = await setup(t, 'live-session');
  const attached = await attach(wire, child.info.targetId);
  assert.equal(attached.error, undefined);
  move(parent, other);
  const mark = wire.clients().length;
  const answer = await wire.send(
    'Runtime.evaluate',
    { expression: 'document.title' },
    attached.result.sessionId
  );
  assert.equal(answer.error, undefined);
  assert.equal(
    wire
      .clients()
      .slice(mark)
      .some((message) => message.method === 'Runtime.evaluate'),
    true
  );
  assert.equal(isHeld(child.info.targetId), false);
});

test('opener freshness accepts concurrent checks when fresh metadata agrees', async (t) => {
  const { wire, child } = await setup(t, 'concurrent');
  const answers = await Promise.all([
    attach(wire, child.info.targetId),
    attach(wire, child.info.targetId),
  ]);
  for (const answer of answers) {
    assert.equal(answer.error, undefined, JSON.stringify(answer));
    assert.ok(answer.result.sessionId);
  }
  assert.equal(isHeld(child.info.targetId), false);
});

for (const relation of [
  'held opener',
  'unknown opener',
  'unheld ordinary opener',
  'seven opener',
]) {
  test(`opener freshness checks the first command after silent reparenting: ${relation}`, async (t) => {
    const wire = protocol(t);
    const root = page(wire, `reparent-root-${relation}`, 'https://seven.sliccy.ai/page');
    const parent = page(wire, `reparent-parent-${relation}`, other, root.info.targetId);
    hold(parent.info.targetId);
    denied(await attach(wire, parent.info.targetId), SIGNIN_HELD);
    const child = page(wire, `reparent-child-${relation}`, other);
    child.info.canAccessOpener = false;
    const attached = await attach(wire, child.info.targetId);
    assert.equal(attached.error, undefined, JSON.stringify(attached));
    if (relation === 'held opener') child.info.openerId = parent.info.targetId;
    if (relation === 'unknown opener') child.info.openerId = 'unavailable-opener';
    if (relation === 'seven opener') child.info.openerId = root.info.targetId;
    if (relation === 'unheld ordinary opener') {
      const ordinary = page(wire, 'reparent-unheld-ordinary', other);
      ordinary.info.canAccessOpener = false;
      child.info.openerId = ordinary.info.targetId;
    }
    child.info.canAccessOpener = true;
    const mark = wire.clients().length;
    const answer = await wire.send(
      'Runtime.evaluate',
      { expression: 'document.title' },
      attached.result.sessionId
    );
    if (relation === 'held opener') {
      denied(answer, SIGNIN_HELD);
      assert.equal(
        wire
          .clients()
          .slice(mark)
          .some((message) => message.method === 'Runtime.evaluate'),
        false
      );
      denied(
        await wire.send(
          'Runtime.evaluate',
          { expression: 'location.href' },
          attached.result.sessionId
        ),
        SIGNIN_HELD
      );
    } else assert.equal(answer.error, undefined, JSON.stringify(answer));
  });
}

for (const method of ['Page.getFrameTree', 'Page.getNavigationHistory', 'DOM.getDocument']) {
  test(`opener freshness checks silent held reparenting before ${method}`, async (t) => {
    const wire = protocol(t);
    const parent = page(wire, `surface-parent-${method}`, other);
    hold(parent.info.targetId);
    const child = page(wire, `surface-child-${method}`, other);
    child.info.canAccessOpener = false;
    const attached = await attach(wire, child.info.targetId);
    assert.equal(attached.error, undefined);
    child.info.openerId = parent.info.targetId;
    child.info.canAccessOpener = true;
    const mark = wire.clients().length;
    denied(await wire.send(method, {}, attached.result.sessionId), SIGNIN_HELD);
    assert.equal(
      wire
        .clients()
        .slice(mark)
        .some((message) => message.method === method),
      false
    );
  });
}
