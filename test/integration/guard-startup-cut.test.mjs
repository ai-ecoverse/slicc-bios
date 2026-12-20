import assert from 'node:assert/strict';
import { test } from 'node:test';
import { flush, ORDINARY, refused, SEVEN, VAULT } from './guard-fake.mjs';
import { rig } from './guard-startup-fixture.mjs';

for (const route of ['devtools', 'extension'])
  test(`${route}: after a protected error cuts the program off, later reader and page navigations cannot commit protected documents`, async (t) => {
    const { b, doc, host, session, call, mark, evals } = await rig(t, route);
    const source = 'globalThis.stockBoundaryMark=true';
    const name = 'stockBinding';
    assert.deepEqual((await mark('Runtime.addBinding', { name })).result, {});
    assert.ok((await mark('Page.addScriptToEvaluateOnNewDocument', { source })).result?.identifier);
    const paused = (n, url) =>
      b.emit({
        sessionId: host,
        method: 'Fetch.requestPaused',
        params: { requestId: n, frameId: 'page', resourceType: 'Document', request: { url } },
      });
    paused('reader', VAULT);
    b.navigate('page', 'chrome-error://chromewebdata/', {
      frame: { unreachableUrl: VAULT, securityOrigin: '://' },
    });
    await flush();
    assert.equal(
      b.events('Target.detachedFromTarget').some((m) => m.params.sessionId === session),
      true
    );
    await refused(b, 'Runtime.evaluate', { expression: '1' }, session);
    paused('ordinary', ORDINARY);
    b.navigate('page', ORDINARY);
    doc(2);
    paused('page', SEVEN);
    paused('history', VAULT);
    call(2, 'after-cut');
    await flush();
    assert.deepEqual(
      b.internal('Fetch.failRequest').map((m) => m.params.requestId),
      ['reader', 'page', 'history']
    );
    assert.deepEqual(
      b.internal('Fetch.continueRequest').map((m) => m.params.requestId),
      ['ordinary']
    );
    assert.deepEqual(b.events('Runtime.bindingCalled'), []);
    assert.ok(!evals.some(([, text]) => text === source));
    b.emit({ method: 'Target.targetDestroyed', params: { targetId: 'page' } });
    await flush();
    const before = b.sent.length;
    paused('destroyed', ORDINARY);
    await flush();
    assert.deepEqual(b.internal('Fetch.continueRequest', before), []);
  });
