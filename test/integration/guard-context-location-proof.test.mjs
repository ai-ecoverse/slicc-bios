import assert from 'node:assert/strict';
import { test } from 'node:test';
import { eventually } from './bios.mjs';
import { ordinary, plainFrame, protocol } from './guard-ordering-fixture.mjs';

const shot = 'Page.captureScreenshot';
const tree = 'Page.getFrameTree';
const runtime = 'Runtime.executionContextCreated';
const next = `${ordinary}/next?document=one`;
const found = (wire, method, sessionId) =>
  eventually(() => {
    const q = wire.held.find((m) => m.method === method && m.sessionId === sessionId);
    assert.ok(q, `waiting for ${method} on ${sessionId}; held ${wire.held.map((m) => m.method)}`);
    return q;
  });

for (const outcome of [
  'unchanged',
  'exact replacement',
  'split fragment',
  'other path',
  'other query bytes',
  'other fragment',
  'malformed split fragment',
  'fresh tree after malformed fragment',
  'other loader',
  'wrong realm origin',
  'no loader',
  'failed tree',
  'realm cleared',
  'stale at publication',
  'loader lost at publication',
  'guardian replaced',
  'stale at capture delivery',
  'superseded by successful proof',
]) {
  test(`a pending capture uses current ordinary context location proof: ${outcome}`, {
    timeout: 6000,
  }, async (t) => {
    const wire = protocol(t);
    const root = 'location-root';
    const guardian = 'guard-location-owner';
    const frame = { ...plainFrame(root), loaderId: 'location-document' };
    if (outcome === 'fresh tree after malformed fragment') frame.urlFragment = '/not-a-fragment';
    const page = wire.target('location-owner', 'page', frame);
    const session = await wire.attach('location-owner');
    assert.equal((await wire.send('Runtime.enable', {}, session)).error, undefined);
    wire.hold((q) => q.method === shot);
    const pending = wire.request(shot, {}, session);
    const response = await found(wire, shot, session);
    const mark = wire.delivered.length;
    const start = wire.sent.length;
    const publication = Promise.withResolvers();
    const delayed = outcome === 'stale at publication' || outcome === 'loader lost at publication';
    if (delayed) {
      wire.inner().queue(session, () => publication.promise);
      t.after(publication.resolve);
    }
    wire.hold(
      (q) =>
        q.id >= 2 ** 30 &&
        ((q.method === 'Runtime.evaluate' && q.params.expression === 'location.href') ||
          (q.method === tree && q.sessionId === guardian))
    );
    const announce = (uniqueId) =>
      wire.emit({
        method: runtime,
        sessionId: session,
        params: {
          context: {
            id: 79,
            uniqueId,
            origin:
              outcome === 'wrong realm origin' ? 'https://other.invalid' : new URL(ordinary).origin,
            name: '',
            auxData: { isDefault: true, type: 'default', frameId: root },
          },
        },
      });
    announce('ordinary-location-world');
    const fragment = outcome === 'split fragment' || outcome === 'other fragment';
    const value = outcome === 'unchanged' ? ordinary : next + (fragment ? '#current' : '');
    let restoreGuardian;
    wire.release(await found(wire, 'Runtime.evaluate', session), {
      result: { result: { type: 'string', value } },
    });
    const needsTree = outcome !== 'unchanged' && outcome !== 'wrong realm origin';
    let overlapping;
    if (needsTree) {
      const q = await found(wire, tree, guardian);
      if (outcome === 'other path') {
        wire.target('other-page');
        const other = await wire.attach('other-page');
        assert.ok(
          (await wire.send(shot, {}, other)).result?.data,
          'another ordinary page is independent'
        );
        overlapping = wire.request(shot, {}, session);
      }
      page.tree.frame = {
        ...frame,
        url:
          outcome === 'other path' || outcome === 'superseded by successful proof'
            ? `${ordinary}/sibling?document=one`
            : outcome === 'other query bytes'
              ? next.replace('one', '%6fne')
              : next,
        ...(fragment
          ? { urlFragment: outcome === 'other fragment' ? '#different' : '#current' }
          : {}),
      };
      if (outcome === 'fresh tree after malformed fragment') delete page.tree.frame.urlFragment;
      if (outcome === 'malformed split fragment') {
        page.tree.frame.url = ordinary;
        page.tree.frame.urlFragment = '/next?document=one';
      }
      if (outcome === 'guardian replaced') {
        const guard = wire.inner();
        const nav = guard.navs.get('location-owner');
        nav.session = 'subsequent-guardian';
        guard.navSessions.set(nav.session, nav);
        restoreGuardian = () => {
          guard.navSessions.delete(nav.session);
          nav.session = guardian;
        };
      }
      if (outcome === 'other loader') page.tree.frame.loaderId = 'different-document';
      if (outcome === 'no loader') delete page.tree.frame.loaderId;
      if (outcome === 'realm cleared')
        wire.emit({ method: 'Runtime.executionContextsCleared', sessionId: session, params: {} });
      wire.release(
        q,
        outcome === 'failed tree' ? { error: { code: -32000, message: 'no tree' } } : undefined
      );
      if (delayed) {
        const guard = wire.inner();
        const record = guard.contextChecks.get(session).get(79);
        assert.equal(await record.promise, true, 'the matching tree initially proved the location');
        if (outcome === 'loader lost at publication') {
          delete page.tree.frame.loaderId;
          wire.hold(() => false);
          await guard.call(tree, {}, guardian);
        } else
          wire.emit({
            method: 'Target.targetInfoChanged',
            params: { targetInfo: { ...page.info, title: 'changed' } },
          });
        publication.resolve();
      }
    }
    await wire.inner().queues.get(session);
    restoreGuardian?.();
    const good = [
      'unchanged',
      'exact replacement',
      'split fragment',
      'fresh tree after malformed fragment',
    ].includes(outcome);
    assert.equal(
      wire.delivered.slice(mark).some((m) => m.method === runtime),
      good || outcome === 'stale at capture delivery'
    );
    if (outcome === 'stale at capture delivery')
      wire.emit({
        method: 'Target.targetInfoChanged',
        params: { targetInfo: { ...page.info, title: 'independent update' } },
      });
    assert.equal(
      wire.sent.slice(start).filter((q) => q.method === tree && q.sessionId === guardian).length,
      outcome === 'loader lost at publication' ? 2 : needsTree ? 1 : 0
    );
    if (outcome === 'superseded by successful proof') {
      const at = wire.delivered.length;
      announce('fresh-ordinary-world');
      wire.release(await found(wire, 'Runtime.evaluate', session), {
        result: { result: { value: next } },
      });
      const treeRead = await found(wire, tree, guardian);
      page.tree.frame = { ...frame, url: next };
      wire.release(treeRead);
      await wire.inner().queues.get(session);
      assert.ok(
        wire.delivered.slice(at).some((m) => m.params?.context?.uniqueId === 'fresh-ordinary-world')
      );
    }
    wire.hold(() => false);
    if (overlapping) {
      const answer = await overlapping.answer;
      assert.ok(answer.error, 'a capture received during the failed proof is not upgraded');
      assert.equal(answer.result, undefined);
    }
    if (!good) {
      page.tree.frame = { ...frame, url: ordinary, loaderId: 'fresh-ordinary-document' };
      const fresh = await wire.send(shot, {}, session);
      assert.equal(fresh.error, undefined, 'a fresh ordinary capture recovers');
      assert.ok(fresh.result?.data);
    }
    wire.release(response);
    const answer = await pending.answer;
    if (good) assert.ok(answer.result?.data, 'verified ordinary capture remains available');
    else {
      assert.ok(answer.error, 'failed context proof vetoes the pending capture');
      assert.equal(answer.result, undefined);
    }
  });
}
