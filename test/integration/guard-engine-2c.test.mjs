import assert from 'node:assert/strict';
import test from 'node:test';
import catalog from '@ai-ecoverse/slicc-browsers/catalog.json' with { type: 'json' };
import vectors from '@ai-ecoverse/slicc-browsers/engine-vectors.json' with { type: 'json' };
import { PROTECTED, protection } from '../../src/seed/guard.js';
import {
  errorFrame,
  failed,
  flush,
  ordinary,
  plainFrame,
  protocol,
} from './guard-state-fixture.mjs';

test('BIOS loads the published page, capture and reply vectors and rejects invalid page identities', () => {
  const engine = protection([]);
  for (const { id, op, frame, page, method, params, observed, result, expect } of vectors.rows) {
    const facts =
      op === 'capture'
        ? frame
        : op === 'page'
          ? vectors.pages[page]
          : { page: vectors.pages[page], method, params, observed, result };
    assert.deepEqual(engine[op](facts), expect, id);
  }
  for (const { id, page, error } of vectors.invalidPages)
    assert.throws(() => engine.page(page), { message: error }, id);
});

for (const reported of ['chrome-error', 'failed URL'])
  test(`2c: a sealed document reports one origin and never forwards content enables (${reported})`, async (t) => {
    const wire = protocol(t);
    const id = 'subject';
    const entry = wire.target(id, 'page', { ...plainFrame('physical'), loaderId: 'ordinary' });
    const s = await wire.attach(id);
    for (const method of ['Page.enable', 'Runtime.enable', 'Log.enable', 'Network.enable'])
      assert.equal((await wire.send(method, {}, s)).error, undefined);
    const privateTitle = 'private offline title';
    const frame = { ...errorFrame('physical'), loaderId: 'failed' };
    entry.tree = { frame };
    entry.info = {
      ...entry.info,
      url: reported === 'chrome-error' ? frame.url : failed,
      title: privateTitle,
    };
    wire.emit({ method: 'Page.frameNavigated', sessionId: 'guard-' + id, params: { frame } });
    await flush();
    const mark = wire.sent.length;
    for (const method of [
      'Runtime.enable',
      'Log.enable',
      'Network.enable',
      'Accessibility.enable',
      'Debugger.enable',
      'DOM.enable',
    ]) {
      assert.ok(!catalog.protectedOrigins.sealedAllowed.includes(method));
      const reply = await wire.send(method, {}, s);
      assert.equal(reply.error?.message, PROTECTED, method);
      assert.ok(!wire.clients(mark).some((m) => m.id === reply.id), method);
    }
    const ix = wire.delivered.length;
    for (const method of [
      'Runtime.bindingCalled',
      'Debugger.scriptParsed',
      'Accessibility.nodesUpdated',
      'Runtime.consoleAPICalled',
      'Log.entryAdded',
    ])
      wire.emit({ method, sessionId: s, params: { payload: privateTitle } });
    wire.emit({ method: 'Page.frameNavigated', sessionId: s, params: { frame } });
    wire.emit({
      method: 'Network.requestWillBeSent',
      sessionId: s,
      params: {
        requestId: 'sealed',
        frameId: frame.id,
        documentURL: failed,
        request: { url: failed },
      },
    });
    wire.emit({ method: 'Target.targetInfoChanged', params: { targetInfo: entry.info } });
    await flush();
    const targetInfo = (await wire.send('Target.getTargetInfo', { targetId: id })).result
      .targetInfo;
    const targets = (await wire.send('Target.getTargets')).result.targetInfos;
    const changed = wire.delivered.slice(ix).find((m) => m.method === 'Target.targetInfoChanged')
      ?.params.targetInfo;
    wire.attached(id, undefined, 'auto-sealed');
    await flush();
    const attached = wire.delivered
      .slice(ix)
      .find((m) => m.method === 'Target.attachedToTarget' && m.params.sessionId === 'auto-sealed')
      ?.params.targetInfo;
    for (const info of [targetInfo, targets[0], changed, attached]) {
      assert.equal(info?.url, new URL(failed).origin);
      assert.equal(info.title, info.url);
    }
    assert.ok(
      !wire.delivered
        .slice(ix)
        .some((m) =>
          [
            'Runtime.bindingCalled',
            'Debugger.scriptParsed',
            'Accessibility.nodesUpdated',
            'Runtime.consoleAPICalled',
            'Log.entryAdded',
          ].includes(m.method)
        )
    );
    assert.ok(!JSON.stringify(wire.delivered.slice(ix)).includes(privateTitle));
    assert.ok(!JSON.stringify(wire.delivered.slice(ix)).includes(failed));
    entry.tree.frame = { ...plainFrame('physical'), loaderId: 'replacement' };
    entry.info = { ...entry.info, url: ordinary, title: 'ordinary again' };
    wire.emit({
      method: 'Page.frameNavigated',
      sessionId: 'guard-' + id,
      params: { frame: entry.tree.frame },
    });
    await flush();
    assert.equal((await wire.send('Runtime.enable', {}, s)).error, undefined);
    assert.equal(
      (await wire.send('Target.getTargetInfo', { targetId: id })).result.targetInfo.title,
      'ordinary again'
    );
  });
