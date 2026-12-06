import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SIGNIN_HELD } from '../../src/seed/guard.js';
import { hold } from '../../src/seed/held.js';
import { plainFrame, protectedOrigin, protocol } from './guard-state-fixture.mjs';

for (const method of ['Target.getTargets', 'Target.attachToTarget']) {
  test(`residual an unnamed protected popup is not privately driven by ${method}`, async (t) => {
    const wire = protocol(t);
    wire.target('held-opener', 'page', {
      ...plainFrame('held-opener'),
      url: `${protectedOrigin}/private`,
      securityOrigin: protectedOrigin,
    });
    hold('held-opener');
    const popup = wire.target('held-popup');
    popup.info.url = '';
    popup.info.openerId = 'held-opener';
    popup.info.canAccessOpener = true;
    const answer = await wire.send(
      method,
      method === 'Target.attachToTarget' ? { targetId: 'held-popup', flatten: true } : {}
    );
    if (method === 'Target.attachToTarget') {
      assert.equal(answer.error?.message, SIGNIN_HELD);
      assert.equal(answer.result, undefined);
    } else {
      assert.equal(answer.error, undefined);
      assert.equal(
        answer.result.targetInfos.some((info) => info.targetId === 'held-popup'),
        false
      );
    }
    assert.equal(
      wire.sent.some(
        (message) =>
          message.method === 'Target.attachToTarget' && message.params.targetId === 'held-popup'
      ),
      false,
      'a human-owned popup is classified without arming a private document interceptor'
    );
  });
}
