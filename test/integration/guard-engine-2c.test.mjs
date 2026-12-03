import assert from 'node:assert/strict';
import test from 'node:test';
import catalog from '@ai-ecoverse/slicc-browsers/catalog.json' with { type: 'json' };
import vectors from '@ai-ecoverse/slicc-browsers/engine-vectors.json' with { type: 'json' };
import { FAILED, PROTECTED, protection } from '../../src/seed/guard.js';
import {
  errorFrame,
  failed,
  flush,
  ordinary,
  plainFrame,
  protocol,
} from './guard-state-fixture.mjs';

test('BIOS loads the published mixed-page command, event, reply and classifier vectors and rejects invalid page identities', () => {
  const engine = protection([]);
  for (const {
    id,
    op,
    frame,
    page,
    method,
    params,
    observed,
    observedGeneration,
    backendError,
    result,
    addressed,
    context,
    url,
    ownerProtected,
    expect,
  } of vectors.rows) {
    const facts =
      op === 'capture'
        ? frame
        : op === 'page'
          ? vectors.pages[page]
          : {
              page: vectors.pages[page],
              method,
              params,
              observed,
              observedGeneration,
              backendError,
              result,
              addressed: vectors.proofs[addressed],
              context: vectors.proofs[context],
            };
    const actual = op === 'har' ? engine.har(url, ownerProtected) : engine[op](facts);
    assert.deepEqual(actual, expect, id);
  }
  for (const { id, page, error } of vectors.invalidPages)
    assert.throws(() => engine.page(page), { message: error }, id);
});

for (const reported of ['chrome-error', 'failed URL'])
  test(`a sealed document forwards stock subscriptions but withholds their content (${reported})`, async (t) => {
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
    const ix = wire.delivered.length;
    for (const [method, params] of [
      ['Page.enable'],
      ['Runtime.enable'],
      ['Log.enable'],
      ['Network.enable'],
      ['DOM.enable'],
      ['CSS.enable'],
      ['Audits.enable'],
      ['Performance.enable'],
      ['Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true }],
      [
        'Emulation.setDeviceMetricsOverride',
        { width: 800, height: 600, deviceScaleFactor: 1, mobile: false },
      ],
      ['Emulation.setTouchEmulationEnabled', { enabled: false }],
    ]) {
      assert.ok(catalog.protectedOrigins.sealedAllowed.includes(method), method);
      const reply = await wire.send(method, params ?? {}, s);
      assert.equal(reply.error, undefined, method + ': ' + JSON.stringify(reply.error));
      assert.ok(
        wire
          .clients(mark)
          .some((m) => m.id === reply.id && m.method === method && m.sessionId === s),
        method
      );
    }
    for (const method of [
      'Accessibility.enable',
      'Debugger.enable',
      'Runtime.addBinding',
      'Page.captureScreenshot',
    ]) {
      assert.ok(!catalog.protectedOrigins.sealedAllowed.includes(method));
      const reply = await wire.send(method, {}, s);
      assert.equal(reply.error?.message, PROTECTED, method);
      assert.ok(!wire.clients(mark).some((m) => m.id === reply.id), method);
    }
    const withheld = [
      'Runtime.bindingCalled',
      'Debugger.scriptParsed',
      'Accessibility.nodesUpdated',
      'Runtime.consoleAPICalled',
      'DOM.documentUpdated',
      'CSS.styleSheetAdded',
      'Log.entryAdded',
      'Audits.issueAdded',
      'Performance.metrics',
    ];
    for (const [enable, method] of [
      ['DOM.enable', 'DOM.documentUpdated'],
      ['CSS.enable', 'CSS.styleSheetAdded'],
      ['Audits.enable', 'Audits.issueAdded'],
    ]) {
      wire.hold((m) => m.id < 2 ** 30 && m.method === enable);
      const pending = wire.request(enable, {}, s);
      await flush();
      const sent = wire.held.find((m) => m.id === pending.id && m.sessionId === s);
      assert.ok(sent, enable + ' reached the browser');
      wire.emit({ method, sessionId: s, params: { payload: privateTitle } });
      wire.release(sent, { result: { payload: privateTitle } });
      const reply = await pending.answer;
      assert.equal(
        reply.error?.message,
        FAILED,
        'a subscription returns only an empty acknowledgement'
      );
      assert.equal(reply.result, undefined);
    }
    wire.hold(() => false);
    for (const method of withheld)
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
    assert.ok(!wire.delivered.slice(ix).some((m) => withheld.includes(m.method)));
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
    const resumed = wire.delivered.length;
    const updates = [
      ['DOM.documentUpdated', {}],
      [
        'CSS.styleSheetAdded',
        { header: { frameId: 'physical', styleSheetId: 'recovered', sourceURL: ordinary } },
      ],
      ['Audits.issueAdded', { issue: { code: 'ContentSecurityPolicyIssue', details: {} } }],
    ];
    for (const [method, params] of updates) wire.emit({ method, params, sessionId: s });
    await flush();
    for (const [method] of updates)
      assert.ok(
        wire.delivered.slice(resumed).some((m) => m.method === method && m.sessionId === s),
        method + ' resumed without re-enabling'
      );
    assert.equal(
      (await wire.send('Target.getTargetInfo', { targetId: id })).result.targetInfo.title,
      'ordinary again'
    );
  });
