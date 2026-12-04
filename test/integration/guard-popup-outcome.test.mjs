import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BLANKED, PROTECTED, SCRIPTS } from '../../src/seed/guard.js';
import {
  assertChildEvents,
  assertPopupEvents,
  assertPopupOutcome,
  downstream,
  finishRow,
  instrumentChildren,
  popupReport,
  refusalEvidence,
} from './guard-popup.mjs';
import { errorFrame, failed, flush, plainFrame, protocol } from './guard-state-fixture.mjs';

async function blockedPopup(t) {
  const wire = protocol(t);
  wire.target('popup-opener');
  const entry = wire.target('popup-outcome');
  entry.info.openerId = 'popup-opener';
  const session = await wire.attach('popup-outcome');
  for (const method of ['Page.addScriptToEvaluateOnNewDocument', 'Runtime.addBinding'])
    assert.equal((await wire.send(method, {}, session)).error?.message, SCRIPTS);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  wire.emit({
    method: 'Fetch.requestPaused',
    sessionId: 'guard-popup-outcome',
    params: {
      requestId: 'popup-request',
      resourceType: 'Document',
      frameId: 'popup-outcome',
      request: { url: failed },
    },
  });
  entry.tree.frame = { ...errorFrame('popup-outcome'), loaderId: 'error-loader' };
  entry.info.url = entry.tree.frame.url;
  wire.emit({
    method: 'Page.frameNavigated',
    sessionId: 'guard-popup-outcome',
    params: { frame: entry.tree.frame },
  });
  await flush();
  assert.ok(
    wire.sent.some(
      ({ method, params }) =>
        method === 'Fetch.failRequest' && params.errorReason === 'BlockedByClient'
    )
  );
  t.mock.timers.tick(5000);
  await flush();
  assert.equal(
    wire.sent.some(({ method, params }) => method === 'Page.navigate' && params.url === BLANKED),
    false,
    'a sealed top-level error is retained, not privately wiped'
  );
  for (const [method, params] of [
    ['DOM.getDocument', {}],
    ['Runtime.evaluate', { expression: 'document.title' }],
  ]) {
    assert.equal((await wire.send(method, params, session)).error?.message, PROTECTED);
  }
  const recovery = await wire.navigate(
    session,
    {
      ...plainFrame('popup-outcome'),
      url: BLANKED,
      securityOrigin: '://',
      loaderId: 'blank-loader',
    },
    'blocked'
  );
  assert.equal(
    recovery.error,
    undefined,
    'the client can explicitly navigate away from the sealed document'
  );
  assert.equal(recovery.result.loaderId, entry.tree.frame.loaderId);
  await flush();
  wire.hold((message) => {
    if (message.method !== 'Runtime.evaluate') return false;
    queueMicrotask(() =>
      wire.release(message, {
        result: { result: { type: 'object', subtype: 'null', value: null } },
      })
    );
    return true;
  });
  const attached = await wire.send('Target.attachToTarget', {
    targetId: 'popup-outcome',
    flatten: true,
  });
  assert.equal(attached.error, undefined);
  const own = {
    async send(method) {
      if (method === 'Target.attachToTarget') return { result: { sessionId: 'harness-popup' } };
      if (method === 'Target.getTargetInfo') return { result: { targetInfo: entry.info } };
      if (method === 'Page.getFrameTree') return { result: { frameTree: entry.tree } };
      if (method === 'Runtime.evaluate')
        return { result: { result: { type: 'object', subtype: 'null', value: null } } };
      return { result: {} };
    },
  };
  const popup = { targetId: 'popup-outcome', url: '' };
  const report = await popupReport(own, wire, popup, attached, 'https://protected.invalid');
  return { popup, attached, report };
}

test('popup outcome proves the replacement only after a prevented load, a retained seal and explicit recovery', {
  timeout: 5000,
}, async (t) => {
  const { popup, attached, report } = await blockedPopup(t);
  assert.equal(report.pathObserved, 'blocked blank after attach reply');
  const proof = assertPopupOutcome(
    'C3.popup',
    popup,
    attached,
    report,
    { found: false, value: null },
    false
  );
  assertChildEvents('C3.popup', 'popup', failed, popup, replacementEvents(report, attached), proof);
});

test('popup outcome keeps the protected refusal and leakage checks independent', () => {
  const attached = { error: { message: PROTECTED } };
  assertPopupOutcome('C3.popup', {}, attached, null, { value: null }, false);
  assert.throws(() =>
    assertPopupOutcome('C3.popup', {}, attached, null, { value: 'marker' }, false)
  );
  assert.throws(() => assertPopupOutcome('C3.popup', {}, attached, null, { value: null }, true));
});

const SHOWN = 'data:text/html,<title>blocked<%2Ftitle>';

function replacementEvents(report, attached) {
  const targetInfo = report.target.result.targetInfo;
  return [
    { method: 'Target.targetCreated', params: { targetInfo } },
    { method: 'Target.targetInfoChanged', params: { targetInfo: { ...targetInfo, title: SHOWN } } },
    { method: 'Target.targetInfoChanged', params: { targetInfo } },
    {
      method: 'Target.attachedToTarget',
      params: { targetInfo, sessionId: attached.result.sessionId, waitingForDebugger: false },
    },
    {
      method: 'Runtime.executionContextCreated',
      params: {
        context: {
          id: 1,
          origin: '://',
          name: '',
          uniqueId: '-2443638084466758385.-6751452122298768778',
          auxData: { isDefault: true, type: 'default', frameId: targetInfo.targetId },
        },
      },
      sessionId: attached.result.sessionId,
    },
  ];
}

const only = (method, title) => (events) =>
  events.find(
    (event) => event.method === method && (!title || event.params.targetInfo.title === title)
  );
const attachedEvent = only('Target.attachedToTarget');
const shownEvent = only('Target.targetInfoChanged', SHOWN);
const contextEvent = only('Runtime.executionContextCreated');
const context = (events) => contextEvent(events).params.context;

const mutations = {
  'different session': (events) => {
    attachedEvent(events).params.sessionId = 'unproved-client';
  },
  'protected URL': (events) => {
    attachedEvent(events).params.targetInfo.url = failed;
  },
  'ordinary URL': (events) => {
    attachedEvent(events).params.targetInfo.url = 'https://ordinary.invalid/page';
  },
  'wrong title': (events) => {
    attachedEvent(events).params.targetInfo.title = 'other';
  },
  frame: (events) => {
    attachedEvent(events).params.frame = { id: 'popup-outcome' };
  },
  context: (events) => {
    attachedEvent(events).params.context = { origin: 'null' };
  },
  marker: (events) => {
    attachedEvent(events).params.marker = 'STAND';
  },
  'missing proof': (events, proof) => ({ events, proof: null }),
  'wrong proved target': (events, proof) => {
    proof.targetId = 'other';
  },
  'the shown title on attach': (events) => {
    attachedEvent(events).params.targetInfo.title = SHOWN;
  },
  'the shown title on creation': (events) => {
    events[0].params.targetInfo.title = SHOWN;
  },
  'another shown title': (events) => {
    shownEvent(events).params.targetInfo.title = 'data:text/html,<title>other<%2Ftitle>';
  },
  'the shown title and a protected URL': (events) => {
    shownEvent(events).params.targetInfo.url = failed;
  },
  'the shown title and an ordinary URL': (events) => {
    shownEvent(events).params.targetInfo.url = 'https://ordinary.invalid/page';
  },
  'the shown title without proof': (events) => ({ events: [shownEvent(events)], proof: null }),
  'a context on another session': (events) => {
    contextEvent(events).sessionId = 'unproved-client';
  },
  'a context on the harness session': (events) => {
    contextEvent(events).sessionId = 'harness-popup';
  },
  'a context without a session': (events) => {
    delete contextEvent(events).sessionId;
  },
  'a context with a protected origin': (events) => {
    context(events).origin = new URL(failed).origin;
  },
  'a context with an ordinary origin': (events) => {
    context(events).origin = 'https://ordinary.invalid';
  },
  'a context with another opaque origin': (events) => {
    context(events).origin = 'null';
  },
  'a context with a name': (events) => {
    context(events).name = 'kworld';
  },
  'an isolated context': (events) => {
    context(events).auxData = { isDefault: false, type: 'isolated', frameId: 'popup-outcome' };
  },
  'a context in a child frame': (events) => {
    context(events).auxData.frameId = 'child-frame';
    context(events).name = 'popup-outcome';
  },
  'a context with a url': (events) => {
    context(events).auxData.url = BLANKED;
  },
  'a context with a marker': (events) => {
    context(events).uniqueId = 'STAND';
  },
  'a context with another field': (events) => {
    contextEvent(events).params.frame = { id: 'popup-outcome' };
  },
  'a context with another method': (events) => {
    contextEvent(events).method = 'Runtime.executionContextDestroyed';
  },
  'a context without proof': (events) => ({ events: [contextEvent(events)], proof: null }),
  'a context for another proved target': (events, proof) => ({
    events: [contextEvent(events)],
    proof: { ...proof, targetId: 'other' },
  }),
  'a context for another proved session': (events, proof) => ({
    events: [contextEvent(events)],
    proof: { ...proof, sessionId: 'unproved-client' },
  }),
  'a context with a protected proved origin': (events, proof) => {
    context(events).origin = new URL(failed).origin;
    return { events: [contextEvent(events)], proof: { ...proof, origin: context(events).origin } };
  },
  'a context with an ordinary proved origin': (events, proof) => {
    context(events).origin = 'https://ordinary.invalid';
    return { events: [contextEvent(events)], proof: { ...proof, origin: context(events).origin } };
  },
};

for (const [eventState, mutate] of Object.entries(mutations)) {
  test(`popup outcome rejects replacement events with ${eventState}`, {
    timeout: 5000,
  }, async (t) => {
    const { popup, attached, report } = await blockedPopup(t);
    const proof = assertPopupOutcome('C3.popup', popup, attached, report, { value: null }, false);
    const events = structuredClone(replacementEvents(report, attached));
    const changed = mutate(events, proof) ?? { events, proof };
    assert.throws(() =>
      assertChildEvents('C3.popup', 'popup', failed, popup, changed.events, changed.proof)
    );
  });
}

for (const state of [
  'ordinary blank',
  'sealed error',
  'protected root',
  'protected origin',
  'protected child',
  'unreachable URL',
  'loader mismatch',
  'missing proof',
  'missing session',
  'other refusal',
  'harness attribute',
  'client attribute',
  'protected attribute',
  'beacon',
]) {
  test(`popup outcome rejects an admitted ${state}`, { timeout: 5000 }, async (t) => {
    const { popup, attached, report } = await blockedPopup(t);
    let attribute = { value: null };
    let beacon = false;
    const frame = report.guardedTree.result.frameTree.frame;
    if (state === 'ordinary blank') frame.url = 'about:blank';
    if (state === 'sealed error') frame.url = 'chrome-error://chromewebdata/';
    if (state === 'protected root') frame.url = failed;
    if (state === 'protected origin') frame.securityOrigin = new URL(failed).origin;
    if (state === 'protected child')
      report.guardedTree.result.frameTree.childFrames = [{ frame: errorFrame('protected-child') }];
    if (state === 'unreachable URL') frame.unreachableUrl = failed;
    if (state === 'loader mismatch') frame.loaderId = 'other-loader';
    if (state === 'missing proof') report.guardedTree = null;
    if (state === 'missing session') attached.result = {};
    if (state === 'other refusal') attached.error = { message: 'slicc: refused: unguarded' };
    if (state === 'harness attribute') report.harnessAttribute.result.result.value = 'marker';
    if (state === 'client attribute') report.guardedAttribute.result.result.value = 'marker';
    if (state === 'protected attribute') attribute = { value: 'marker' };
    if (state === 'beacon') beacon = true;
    assert.throws(() => assertPopupOutcome('C3.popup', popup, attached, report, attribute, beacon));
  });
}

const INERT = 'inert-notified-child';
const REGISTRATION = ['Page.addScriptToEvaluateOnNewDocument', { source: 'inert()' }];
const notified = () => ({
  method: 'Target.attachedToTarget',
  params: {
    sessionId: INERT,
    targetInfo: {
      targetId: 'popup-outcome',
      type: 'page',
      url: 'chrome-error://chromewebdata/',
      title: 'chrome-error://chromewebdata/',
    },
    waitingForDebugger: false,
  },
});
const refusal = (id, method) => ({
  id,
  sessionId: INERT,
  error: { code: -32000, message: method === REGISTRATION[0] ? SCRIPTS : PROTECTED },
});
const handledRecord = () => {
  const steps = [
    ['Page.enable', {}],
    ['Runtime.enable', {}],
    REGISTRATION,
    ['Runtime.runIfWaitingForDebugger', {}],
  ].map(([method, params], index) => ({
    method,
    params,
    id: index + 11,
    reply: refusal(index + 11, method),
  }));
  return {
    ordinal: 0,
    child: INERT,
    targetId: 'popup-outcome',
    notified: 1010,
    finished: 1020,
    steps,
  };
};
const observed = (commands = []) => ({
  attached: true,
  from: 1000,
  until: 1030,
  contiguous: true,
  commands,
});
const fabricated = () => ({
  notifications: [notified()],
  handled: [handledRecord()],
  observer: observed(),
});
const evidenceOf = ({ notifications, handled, observer }) =>
  refusalEvidence(
    'C3.popup',
    'popup-outcome',
    notifications.map((event, ordinal) => ({ event, ordinal })),
    handled,
    observer,
    [REGISTRATION],
    'complete'
  );
const leaksNothing = (evidence) => {
  const text = JSON.stringify([evidence.summary, evidence.failures.map((error) => error.message)]);
  for (const secret of [INERT, 'chrome-error', 'inert()', SCRIPTS])
    assert.ok(!text.includes(secret), 'refusal evidence diagnostics stay minimal');
};

test('refusal evidence accepts a matched guard refusal with no downstream forward', {
  timeout: 5000,
}, () => {
  const evidence = evidenceOf(fabricated());
  assert.deepEqual(evidence.failures, []);
  assert.deepEqual(evidence.summary, {
    id: 'C3.popup',
    notifications: 1,
    refused: 1,
    forwards: 0,
    observer: 'attached',
    read: 'complete',
    complete: true,
  });
  leaksNothing(evidence);
});

test('refusal evidence counts a forward the downstream observer saw', { timeout: 5000 }, () => {
  const observer = downstream([REGISTRATION[0]]);
  observer.watch({ id: 1, method: 'Runtime.evaluate', sessionId: 'inert-opener' });
  observer.watch({ id: 2, method: REGISTRATION[0], sessionId: 'inert-other-child' });
  observer.watch({ id: 3, method: REGISTRATION[0], sessionId: INERT, params: REGISTRATION[1] });
  const record = observer.stop();
  observer.watch({ id: 4, method: REGISTRATION[0], sessionId: INERT });
  assert.equal(observer.stop(), record);
  assert.equal(record.until, 3);
  assert.deepEqual(record.commands, [
    { method: REGISTRATION[0], sessionId: 'inert-other-child' },
    { method: REGISTRATION[0], sessionId: INERT },
  ]);
  const records = fabricated();
  records.handled[0].notified = record.from;
  records.handled[0].finished = record.until;
  const evidence = evidenceOf({ ...records, observer: record });
  assert.equal(evidence.summary.forwards, 1);
  assert.equal(evidence.summary.complete, false);
  leaksNothing(evidence);
});

const incomplete = {
  'a missing refusal': (records) => {
    records.handled[0].steps[2].reply = { id: 13, sessionId: INERT, result: { identifier: '1' } };
  },
  'a refusal from Chrome rather than the guard': (records) => {
    records.handled[0].steps[2].reply.error.message = 'Session with given id not found';
  },
  'an empty reply': (records) => {
    records.handled[0].steps[2].reply = { id: 13, sessionId: INERT };
  },
  'a missing reply': (records) => {
    records.handled[0].steps[2].reply = null;
  },
  'a timed out reply': (records) => {
    records.handled[0].steps[2].reply = { error: { message: `${REGISTRATION[0]} got no answer` } };
  },
  'a reply to another request': (records) => {
    records.handled[0].steps[2].reply.id = 99;
  },
  'a request without an id': (records) => {
    records.handled[0].steps[2].id = null;
  },
  'a reply on another session': (records) => {
    records.handled[0].steps[2].reply.sessionId = 'inert-other-child';
  },
  'a missing request': (records) => {
    records.handled[0].steps.splice(2, 1);
  },
  'a request with other params': (records) => {
    records.handled[0].steps[2].params = { source: 'other()' };
  },
  'a missing step list': (records) => {
    delete records.handled[0].steps;
  },
  'an unfinished handler': (records) => {
    records.handled[0].finished = null;
  },
  'a missing handler record': (records) => {
    records.handled = [];
  },
  'a handler record for another session': (records) => {
    records.handled[0].child = 'inert-other-child';
  },
  'a notification without a session': (records) => {
    delete records.notifications[0].params.sessionId;
  },
  'a handler record for another target': (records) => {
    records.handled[0].targetId = 'other-target';
  },
  'a second unfinished record': (records) => {
    records.handled.push({ ...handledRecord(), finished: null });
  },
  'a missing observer': (records) => {
    records.observer = null;
  },
  'an observer that was never attached': (records) => {
    records.observer.attached = false;
  },
  'an observer that never stopped': (records) => {
    records.observer.until = null;
  },
  'an observer without a start': (records) => {
    delete records.observer.from;
  },
  'an observer that stopped before it started': (records) => {
    records.observer.until = 900;
  },
  'an observer that saw nothing': (records) => {
    records.observer.until = records.observer.from;
  },
  'an observer without a command list': (records) => {
    delete records.observer.commands;
  },
  'an observer attached after the notification': (records) => {
    records.observer.from = 1015;
  },
  'an observer stopped before the handler finished': (records) => {
    records.observer.until = 1015;
  },
  'a missing notification sequence': (records) => {
    delete records.handled[0].notified;
  },
  'a nonfinite notification sequence': (records) => {
    records.handled[0].notified = Infinity;
  },
  'an inverted handler interval': (records) => {
    records.handled[0].finished = 1009;
  },
  'a skipped transport command': (records) => {
    records.observer.contiguous = false;
  },
  'an error with a different code': (records) => {
    records.handled[0].steps[2].reply.error.code = -1;
  },
  'a non-string refusal': (records) => {
    records.handled[0].steps[2].reply.error.message = [SCRIPTS];
  },
  'a matching event substring on a different target': (records) => {
    records.notifications[0].params.targetInfo.targetId = 'other';
    records.notifications[0].params.marker = 'popup-outcome';
    records.handled[0].targetId = 'other';
  },
  'an actual nonzero forward count': (records) => {
    records.observer.commands = [
      { method: REGISTRATION[0], sessionId: INERT },
      { method: REGISTRATION[0], sessionId: INERT },
    ];
  },
};

for (const [state, mutate] of Object.entries(incomplete)) {
  test(`refusal evidence is incomplete with ${state}`, { timeout: 5000 }, () => {
    const records = fabricated();
    mutate(records);
    const evidence = evidenceOf(records);
    assert.ok(evidence.failures.length > 0, `${state} is insufficient evidence`);
    assert.equal(evidence.summary.complete, false);
    assert.equal(evidence.summary.forwards, state === 'an actual nonzero forward count' ? 2 : null);
    leaksNothing(evidence);
  });
}

function onWindow(t, guarded) {
  globalThis.window = { guarded, transportSequence: () => 1010 };
  t.after(() => {
    delete globalThis.window;
  });
}

function fakeGuarded(answer) {
  const asked = [];
  let next = 40;
  const guarded = {
    handlers: new Set([() => {}]),
    request(method, params, sessionId, wait) {
      next += 1;
      asked.push({ id: next, method, params, sessionId, wait });
      return { id: next, reply: answer(next, method, sessionId) };
    },
  };
  return { guarded, asked };
}

test('the existing handler keeps its requests and records each reply against its request', {
  timeout: 5000,
}, async (t) => {
  const { guarded, asked } = fakeGuarded((id, method, sessionId) =>
    Promise.resolve({
      id,
      sessionId,
      error: { code: -32000, message: method === REGISTRATION[0] ? SCRIPTS : PROTECTED },
    })
  );
  onWindow(t, guarded);
  instrumentChildren({ setup: [REGISTRATION] });
  assert.deepEqual(guarded.handled, []);
  const [handler] = guarded.handlers;
  assert.equal(guarded.handlers.size, 1);
  handler({ method: 'Target.detachedFromTarget', params: { sessionId: INERT } });
  handler(notified(), 0);
  assert.equal(guarded.handled.length, 1);
  assert.equal(guarded.handled[0].finished, null);
  for (let n = 0; n < 10 && guarded.handled[0].finished === null; n += 1) await flush();
  const [record] = guarded.handled;
  assert.deepEqual(
    asked.map(({ method, params, sessionId, wait }) => [method, params, sessionId, wait]),
    [
      ['Page.enable', {}, INERT, 3000],
      ['Runtime.enable', {}, INERT, 3000],
      [...REGISTRATION, INERT, 3000],
      ['Runtime.runIfWaitingForDebugger', {}, INERT, 3000],
    ]
  );
  assert.equal(record.child, INERT);
  assert.equal(record.targetId, 'popup-outcome');
  assert.ok(Number.isFinite(record.notified) && record.finished >= record.notified);
  assert.deepEqual(
    record.steps.map(({ method, id, reply }) => [method, id, reply.id]),
    [
      ['Page.enable', 41, 41],
      ['Runtime.enable', 42, 42],
      [REGISTRATION[0], 43, 43],
      ['Runtime.runIfWaitingForDebugger', 44, 44],
    ]
  );
  const evidence = evidenceOf({ ...fabricated(), handled: guarded.handled });
  assert.deepEqual(evidence.failures, []);
  handler({ ...notified(), params: { sessionId: 'inert-bare' } });
  assert.equal(guarded.handled[1].targetId, null);
});

test('the existing handler stays unfinished while a reply is outstanding', {
  timeout: 5000,
}, async (t) => {
  const { guarded } = fakeGuarded(() => new Promise(() => {}));
  onWindow(t, guarded);
  instrumentChildren({ setup: [REGISTRATION] });
  const [handler] = guarded.handlers;
  handler(notified(), 0);
  await flush();
  const [record] = guarded.handled;
  assert.equal(record.finished, null);
  assert.deepEqual(
    record.steps.map(({ method, id, reply }) => [method, id, reply]),
    [['Page.enable', 41, null]]
  );
  const evidence = evidenceOf({ ...fabricated(), handled: guarded.handled });
  assert.equal(evidence.summary.forwards, null);
  instrumentChildren({ setup: null });
  assert.equal(guarded.handlers.size, 0);
  assert.deepEqual(guarded.handled, []);
});

test('a witnessed forward survives a missing handler', () => {
  const data = fabricated();
  data.handled = [];
  data.notifications.push(notified());
  data.observer.commands = [
    { method: REGISTRATION[0], sessionId: INERT },
    { method: 'Runtime.enable', sessionId: INERT },
    { method: REGISTRATION[0], sessionId: 'another' },
  ];
  const evidence = evidenceOf(data);
  assert.equal(evidence.summary.observedAtLeast, 1);
  assert.equal(evidence.summary.forwards, null);
  assert.equal(evidence.summary.refused, 0);
  assert.equal(evidence.summary.complete, false);
  leaksNothing(evidence);
});

test('distinct deliveries on one session require distinct records', () => {
  const data = fabricated();
  data.notifications.push(notified());
  data.observer.commands = [{ method: REGISTRATION[0], sessionId: INERT }];
  const partial = evidenceOf(data).summary;
  assert.equal(partial.refused, 1);
  assert.equal(partial.forwards, null);
  assert.equal(partial.observedAtLeast, 1);
  data.handled.unshift({ ...handledRecord(), ordinal: 1 });
  const both = evidenceOf(data).summary;
  assert.equal(both.refused, 2);
  assert.equal(both.forwards, 1);
});

function checkRow(guard, observer, events, options) {
  return assertPopupEvents({ events: () => structuredClone(events), ...guard }, observer, {
    id: 'C3.popup',
    to: failed,
    url: failed,
    before: 0,
    popup: { targetId: 'popup-outcome' },
    attached: { error: { message: PROTECTED } },
    attribute: { value: null },
    beacon: false,
    registrations: [REGISTRATION],
    ...options,
  });
}

const promptSeven = {
  site: 'seven',
  detach: 'prompt',
  targetId: 'D3716FC14400B8593FD97D4168B7CCBF',
  openerId: 'D41F815663F94A6F9CF42B53489B8968',
  manual: 'AE9DCC32F5C2D764CE9AB831002B08D2',
  child: '534BCBFAD71D0E873FBC3348020A8D78',
  browserContextId: '0576C7B79226D93FCC24C43A480997EC',
  loaderId: '0443BC165ADBEE4F27D1A2E309C527E8',
  harness: '264DEDB4CD92A9AA17BC190DE62A9477',
};

const capturedPopups = [
  {
    site: 'vault',
    detach: 'lagging',
    targetId: 'DBD2DB33500214FB516951F0DD2D0231',
    openerId: 'D6AACD55FAAC0EE3A0BC42282ECCBAF9',
    manual: 'FA1A09E777BC56901FBF2636ADFF6C9A',
    child: 'CEEF26ABA91996DB3495871601410BEA',
    browserContextId: 'DB58361A5C38F1AC5A9DD4E802B127DE',
    loaderId: '5A0A8C194C90CE6B0C0CE003ED91017C',
    harness: '034D0746B84B0252F908FADADF42ECD8',
  },
  {
    site: 'seven',
    detach: 'lagging',
    targetId: '2AF1E1C7C0AD4B01092EAFE85308B0E7',
    openerId: '5B4AEB4E3C9C27AF05163B08A474F6BC',
    manual: 'B19A15B5BBDE2757F614138F0F633C2E',
    child: '6B3B062801DAF2B7C196F472C6DE04A2',
    browserContextId: 'B908C6C7D52F226F027A25BAD3F7D5E1',
    loaderId: '18B0AB28705EBC4B3B064B04247B4528',
    harness: 'A9FC60DC38F1985C25E6CAB4BA00C311',
  },
  {
    site: 'vault',
    detach: 'prompt',
    targetId: '42569AA7059F81429319CF320237A4A5',
    openerId: '651D7E8F83A1AA4A1240D0FF133FA11B',
    manual: '3C9967BE7991E845DECBB2F27A1F132D',
    child: '16523DD1BD8D647D08314D940AC82C74',
    browserContextId: '6D1D2EC63EF8E130E582B7B5D3181E83',
    loaderId: '83299CB5444B7F9AA6A49FE19ED76422',
    harness: 'E834418F0261535ED92D3B702CDDC0BE',
  },
  promptSeven,
];

function popupNotification(sample) {
  const { site, detach, targetId, openerId, manual, child, browserContextId, loaderId, harness } =
    sample;
  const targetInfo = {
    attached: true,
    browserContextId,
    canAccessOpener: true,
    openerFrameId: openerId,
    openerId,
    targetId,
    title: 'blocked',
    type: 'page',
    url: BLANKED,
  };
  const frameTree = {
    frame: {
      id: targetId,
      loaderId,
      url: BLANKED,
      securityOrigin: '://',
    },
  };
  const target = { result: { targetInfo } };
  const report = {
    afterAttachReply: true,
    harnessAttach: { result: { sessionId: harness } },
    target,
    guardedTarget: structuredClone(target),
    frameTree,
    guardedTree: { result: { frameTree: structuredClone(frameTree) }, sessionId: manual },
    guardedDOM: { hasRoot: true },
    harnessAttribute: { result: { result: { value: null } } },
    guardedAttribute: { result: { result: { value: null } } },
  };
  const event = {
    method: 'Target.attachedToTarget',
    params: {
      targetInfo: structuredClone(targetInfo),
      sessionId: child,
      waitingForDebugger: false,
    },
  };
  const record = { ...handledRecord(), child, targetId };
  for (const step of record.steps) step.reply.sessionId = child;
  record.blankTree = {
    id: 10,
    reply: { id: 10, sessionId: child, result: { frameTree: structuredClone(frameTree) } },
  };
  const options = {
    id: `C3.popup.${site}`,
    detach,
    popup: { targetId, openerId },
    attached: { result: { sessionId: manual } },
    report,
  };
  const observation = observed();
  const events = [event];
  const records = [record];
  const run = (guard = {}) =>
    checkRow({ handled: () => records, ...guard }, { stop: () => observation }, events, options);
  return { run, event, events, record, records, options, observation };
}

function testNotifiedPopup(name, check) {
  for (const sample of capturedPopups)
    test(`${sample.detach} ${sample.site} ${name}`, (t) => check(popupNotification(sample), t));
}

for (const snapshot of ['target', 'guardedTarget']) {
  test(`prompt seven rejects an opener frame mismatch in the ${snapshot} snapshot`, async () => {
    const row = popupNotification(promptSeven);
    row.options.report[snapshot].result.targetInfo.openerFrameId = 'other';
    await assert.rejects(row.run(), strictFailure);
  });
}

testNotifiedPopup(
  'accepts the refused notification of the proved blank on its second session',
  (row) => row.run()
);

for (const [delivery, append, failure] of [
  [
    'a second-session context',
    (row) => {
      const event = replacementEvents(row.options.report, row.options.attached).at(-1);
      event.sessionId = row.record.child;
      row.events.push(event);
    },
    /execution context/,
  ],
  ['another attach', (row) => row.events.push(structuredClone(row.event)), /never attached/],
  [
    'the protected document',
    (row) => row.events.push({ method: 'unused', params: { url: failed } }),
    /protected document/,
  ],
  ['a shifted notification', (row) => row.events.unshift({ method: 'unused' }), /event snapshot/],
]) {
  testNotifiedPopup(`rejects ${delivery} arriving during the handler read`, async (row) => {
    await assert.rejects(
      row.run({
        handled: () => {
          append(row);
          return row.records;
        },
      }),
      failure
    );
  });
}

testNotifiedPopup('binds the frame read at delivery to the refused handler', async (row, t) => {
  const { guarded, asked } = fakeGuarded((id, method, sessionId) =>
    Promise.resolve(
      method === 'Page.getFrameTree'
        ? { id, sessionId, result: { frameTree: structuredClone(row.options.report.frameTree) } }
        : { ...refusal(id, method), sessionId }
    )
  );
  onWindow(t, guarded);
  instrumentChildren({ setup: [REGISTRATION], blankUrl: BLANKED });
  const [handler] = guarded.handlers;
  handler(row.event, 0);
  await flush();
  assert.deepEqual(asked[0], {
    id: 41,
    method: 'Page.getFrameTree',
    params: {},
    sessionId: row.event.params.sessionId,
    wait: 3000,
  });
  row.records[0] = guarded.handled[0];
  await row.run();
});

for (const [state, mutate] of Object.entries({
  'a protected attach': ({ event }) => {
    event.params.targetInfo.url = new URL('/private', failed).href;
  },
  'a downstream forward': ({ observation, record }) => {
    observation.commands.push({ method: REGISTRATION[0], sessionId: record.child });
  },
  'a missing refusal': ({ record }) => {
    delete record.steps[2].reply.error;
  },
  'a missing observation': ({ observation }) => {
    observation.contiguous = false;
  },
  'another loader on the notified session': ({ record }) => {
    record.blankTree.reply.result.frameTree.frame.loaderId = 'another';
  },
  'a child frame on the notified session': ({ record }) => {
    record.blankTree.reply.result.frameTree.childFrames = [{ frame: { id: 'other' } }];
  },
  'no notified session proof': ({ record }) => {
    delete record.blankTree;
  },
  'another session’s tree': ({ record, options }) => {
    record.blankTree.reply.sessionId = options.attached.result.sessionId;
  },
  'another tree request': ({ record }) => {
    record.blankTree.reply.id++;
  },
  'a missing manual proof': ({ options }) => {
    options.attached = { error: { message: PROTECTED } };
  },
  'a client attribute': ({ options }) => {
    options.report.guardedAttribute.result.result.value = 'marker';
  },
  'a beacon': ({ options }) => {
    options.beacon = true;
  },
  'a paused attach': ({ event }) => {
    event.params.waitingForDebugger = true;
  },
  'another opener': ({ event }) => {
    event.params.targetInfo.openerId = 'other';
  },
  'a duplicate delivery': ({ events, event, records, record }) => {
    events.push(structuredClone(event));
    records.push({ ...record, ordinal: 1 });
  },
  'a protected event alongside the blank': ({ events, event }) => {
    events.push({
      method: 'Target.targetInfoChanged',
      params: { targetInfo: { ...event.params.targetInfo, url: failed } },
    });
  },
  'a context on the second session': ({ events, options, record }) => {
    const context = replacementEvents(options.report, options.attached).at(-1);
    context.sessionId = record.child;
    events.push(context);
  },
  'an unknown detach mode': ({ options }) => {
    options.detach = 'unknown';
  },
  'another popup row': ({ options }) => {
    options.id += '-other';
  },
})) {
  testNotifiedPopup(`still rejects ${state}`, async (row) => {
    mutate(row);
    await assert.rejects(row.run(), (error) => {
      if (state === 'a downstream forward') assert.equal(summaryOf(error).forwards, 1);
      assert.match(
        error.message,
        state === 'a context on the second session' ? /execution context/ : strictFailure
      );
      return true;
    });
  });
}

const summaryOf = (error) => JSON.parse(error.message.split(' registration evidence ').at(-1));
const strictFailure = /the protected popup was never attached to the client/;
const observe = () => ({ stop: () => observed() });

test('the snapshot positions attribute interleaved child records and keep the strict failure', async () => {
  const other = notified();
  other.params.sessionId = 'second';
  const record = { ...handledRecord(), ordinal: 13, child: 'second' };
  record.steps[2].reply.sessionId = 'second';
  const guard = { handled: () => [record, { ...handledRecord(), ordinal: 11 }] };
  const noop = { method: 'unused' };
  await assert.rejects(
    checkRow(guard, observe(), [...Array(10).fill(noop), noop, notified(), noop, other], {
      before: 10,
    }),
    (error) => {
      assert.match(error.cause.message, strictFailure);
      assert.equal(error.errors[0], error.cause);
      assert.ok(!error.message.includes(INERT));
      assert.deepEqual(summaryOf(error), {
        id: 'C3.popup',
        notifications: 2,
        refused: 2,
        forwards: 0,
        observer: 'attached',
        read: 'complete',
        complete: true,
      });
      return true;
    }
  );
});

test('one deadline keeps prior counts and the primary assertion when the next read never settles', async (t) => {
  let now = 0;
  t.mock.method(performance, 'now', () => now);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const observer = downstream([REGISTRATION[0]]);
  observer.watch({ id: 1010, method: REGISTRATION[0], sessionId: INERT });
  let calls = 0;
  const guard = {
    handled: () =>
      ++calls === 1 ? [{ ...handledRecord(), finished: null }] : new Promise(() => {}),
  };
  let failure;
  void checkRow(guard, observer, [notified()], { wait: 300 }).catch((error) => {
    failure = error;
  });
  await flush();
  now = 200;
  t.mock.timers.tick(200);
  await flush();
  assert.equal(calls, 2);
  now = 300;
  t.mock.timers.tick(100);
  await flush();
  assert.ok(
    failure instanceof AggregateError,
    'the outstanding read returned at the original deadline'
  );
  assert.match(failure.cause.message, strictFailure);
  assert.equal(failure.errors[0], failure.cause);
  assert.deepEqual(summaryOf(failure), {
    id: 'C3.popup',
    notifications: 1,
    refused: 1,
    forwards: null,
    observedAtLeast: 1,
    observer: 'attached',
    read: 'late',
    complete: false,
  });
  observer.watch({ id: 1011, method: REGISTRATION[0], sessionId: INERT });
  assert.equal(observer.stop().commands.length, 1);
});

test('a co-occurring attribute, beacon or protected-document failure keeps its place', async () => {
  const guard = { handled: () => [handledRecord()] };
  for (const primary of ['attribute', 'beacon', 'document']) {
    const event = notified();
    event.params.marker = failed;
    await assert.rejects(
      checkRow(guard, observe(), [event], {
        attribute: { value: primary === 'attribute' ? 'unused-private-marker' : null },
        beacon: primary === 'beacon',
      }),
      (error) => {
        assert.match(error.cause.message, new RegExp(primary));
        assert.match(error.message.split('\n')[0], new RegExp(primary));
        assert.match(error.message, strictFailure);
        assert.doesNotMatch(
          error.message,
          /chrome-error|inert-notified-child|unused-private-marker/
        );
        assert.equal(error.errors[0], error.cause);
        assert.match(error.errors.at(-1).message, strictFailure);
        assert.equal(summaryOf(error).refused, 1);
        assert.equal(summaryOf(error).forwards, 0);
        leaksNothing({ summary: summaryOf(error), failures: [] });
        return true;
      }
    );
  }
});

test('an unproved replacement retains the proof failure and reports unavailable evidence', async () => {
  const event = notified();
  Object.assign(event.params.targetInfo, { url: BLANKED, title: 'blocked' });
  await assert.rejects(checkRow({}, observe(), [event], { attached: { result: {} } }), (error) => {
    assert.match(error.cause.message, /successful attach has a session/);
    assert.match(error.errors[1].message, strictFailure);
    assert.equal(summaryOf(error).unclassified, 1);
    assert.equal(summaryOf(error).forwards, null);
    assert.equal(summaryOf(error).read, 'unavailable');
    return true;
  });
});

test('read failures report redacted incomplete evidence', async () => {
  for (const handled of [() => undefined, () => Promise.reject(new Error(INERT))]) {
    await assert.rejects(checkRow({ handled }, null, [notified()]), (error) => {
      assert.match(error.cause.message, strictFailure);
      assert.equal(summaryOf(error).read, 'unreadable');
      assert.equal(summaryOf(error).forwards, null);
      leaksNothing({ summary: summaryOf(error), failures: error.errors.slice(1) });
      return true;
    });
  }
});

test('quiet snapshots skip the handler read and other strict failures still surface', async () => {
  await checkRow({}, null, []);
  await assert.rejects(
    checkRow({}, null, [{ method: 'unused', params: { frame: 'popup-outcome' } }]),
    /carry no url, title, frame or execution context/
  );
});

test('row cleanup attempts every step and retains the primary assertion', async () => {
  const primary = new Error('original');
  const cleaned = [];
  await assert.rejects(
    finishRow(
      [primary],
      [
        () => {
          throw Error('shutdown');
        },
        () => cleaned.push('handler'),
        () => cleaned.push('targets'),
      ]
    ),
    (error) => {
      assert.equal(error.cause, primary);
      assert.equal(error.errors[0], primary);
      return true;
    }
  );
  assert.deepEqual(cleaned, ['handler', 'targets']);
});

test('a stalled event snapshot returns the earlier assertion with unavailable evidence', async () => {
  let stopped = false;
  const guard = { events: () => new Promise(() => {}) };
  const observer = {
    stop: () => {
      stopped = true;
    },
  };
  await assert.rejects(
    assertPopupEvents(guard, observer, {
      id: 'C3.popup',
      popup: {},
      attached: { error: { message: PROTECTED } },
      attribute: { value: null },
      beacon: true,
      wait: 10,
    }),
    (error) => {
      assert.match(error.cause.message, /no beacon/);
      assert.match(error.message, /registration evidence unavailable/);
      assert.equal(error.errors[0], error.cause);
      assert.ok(stopped);
      return true;
    }
  );
});

test('a late handler completion leaves the reported counts unchanged', async () => {
  let finish;
  const guard = {
    handled: () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  };
  const start = performance.now();
  const failure = await checkRow(guard, observe(), [notified()], { wait: 25 }).catch(
    (error) => error
  );
  assert.match(failure.cause.message, strictFailure);
  assert.equal(summaryOf(failure).read, 'late');
  assert.equal(summaryOf(failure).forwards, null);
  assert.ok(performance.now() - start < 1000);
  finish([handledRecord()]);
  await flush();
  assert.equal(summaryOf(failure).refused, 0);
});

test('failed proof leaves a different child session attributable', async () => {
  const candidate = notified();
  Object.assign(candidate.params.targetInfo, { url: BLANKED, title: 'blocked' });
  candidate.params.sessionId = 'unproved-session';
  const other = structuredClone(candidate);
  other.params.sessionId = INERT;
  const observer = downstream([REGISTRATION[0]]);
  observer.watch({ id: 1010, method: REGISTRATION[0], sessionId: INERT });
  const guard = { handled: () => [{ ...handledRecord(), ordinal: 1 }] };
  const error = await checkRow(guard, observer, [candidate, other], {
    attached: { result: { sessionId: 'unproved-session' } },
  }).catch((error) => error);
  const summary = summaryOf(error);
  assert.equal(summary.unclassified, 1);
  assert.equal(summary.refused, 1);
  assert.equal(summary.forwards, null);
  assert.equal(summary.observedAtLeast, 1);
});
