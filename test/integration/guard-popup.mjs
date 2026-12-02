import assert from 'node:assert/strict';
import { isDeepStrictEqual } from 'node:util';
import { BLANKED, PROTECTED, protection } from '../../src/seed/guard.js';

const SHOWN = 'data:text/html,<title>blocked<%2Ftitle>';

export async function popupReport(own, guard, popup, answer, origin) {
  const report = {
    afterAttachReply: true,
    observedAt: Date.now(),
    discoveredUrl: popup.url,
    answer,
  };
  const capture = (promise) => promise.catch((error) => ({ error: { message: String(error) } }));
  const attribute = {
    expression: "document.documentElement?.getAttribute('data-k') ?? null",
    returnByValue: true,
  };
  let sessionId;
  try {
    const attached = await capture(
      own.send('Target.attachToTarget', {
        targetId: popup.targetId,
        flatten: true,
      })
    );
    report.harnessAttach = attached;
    sessionId = attached.result?.sessionId;
    const client = answer.result?.sessionId;
    const [
      target,
      tree,
      guardedTarget,
      guardedTree,
      guardedDOM,
      harnessAttribute,
      guardedAttribute,
    ] = await Promise.all([
      capture(own.send('Target.getTargetInfo', { targetId: popup.targetId })),
      sessionId ? capture(own.send('Page.getFrameTree', {}, sessionId)) : attached,
      capture(guard.send('Target.getTargetInfo', { targetId: popup.targetId }, undefined, 3000)),
      client ? capture(guard.send('Page.getFrameTree', {}, client, 3000)) : null,
      client ? capture(guard.send('DOM.getDocument', { depth: 0 }, client, 3000)) : null,
      sessionId ? capture(own.send('Runtime.evaluate', attribute, sessionId)) : null,
      client ? capture(guard.send('Runtime.evaluate', attribute, client, 3000)) : null,
    ]);
    const frameTree = tree.result?.frameTree;
    const frame = frameTree?.frame;
    const frames = (node) =>
      node?.frame ? [node.frame, ...(node.childFrames ?? []).flatMap(frames)] : [];
    const is = protection(origin);
    const live = frames(frameTree).some(
      (entry) => is.url(entry.url) || is.url(entry.securityOrigin)
    );
    const error = frame?.url?.startsWith('chrome-error:') || frame?.unreachableUrl;
    report.target = target;
    report.frameTree = frameTree ?? tree;
    report.loaderId = frame?.loaderId ?? null;
    report.securityOrigin = frame?.securityOrigin ?? null;
    report.guardedTarget = guardedTarget;
    report.guardedTree = guardedTree;
    report.guardedDOM = guardedDOM && {
      error: guardedDOM.error,
      hasRoot: Boolean(guardedDOM.result?.root),
    };
    report.harnessAttribute = harnessAttribute;
    report.guardedAttribute = guardedAttribute;
    report.pathObserved = live
      ? 'protected frame after attach reply'
      : error
        ? guardedDOM?.error?.message === PROTECTED
          ? 'sealed error/recovery candidate'
          : 'error document after attach reply'
        : frame?.url === BLANKED
          ? 'blocked blank after attach reply'
          : frame?.url?.startsWith('about:blank')
            ? 'ordinary blank after attach reply'
            : 'unknown';
  } catch (error) {
    report.diagnosticError = String(error);
  } finally {
    if (sessionId) {
      try {
        report.detached = await own.send('Target.detachFromTarget', { sessionId });
      } catch (error) {
        report.detachError = String(error);
      }
    }
  }
  report.observedUntil = Date.now();
  return report;
}

function blankFrame(tree, targetId) {
  const frame = tree?.frame;
  assert.equal(frame?.id, targetId, 'the popup root matches the target');
  assert.equal(frame.url, BLANKED, 'the popup frame is the blocked replacement');
  assert.ok(['://', 'null'].includes(frame.securityOrigin), 'the popup has an opaque origin');
  assert.ok(!frame.parentId && !frame.unreachableUrl && !frame.urlFragment);
  assert.deepEqual(tree.childFrames ?? [], [], 'the blocked replacement has no child frames');
  assert.ok(typeof frame.loaderId === 'string' && frame.loaderId, 'the popup loader is known');
  return frame;
}

export function assertPopupOutcome(id, popup, attached, report, attribute, beacon, onFailure) {
  const failures = [];
  let proof;
  const check = (label, assertion) => {
    const message = `${id}: ${label}`;
    try {
      assertion(message);
    } catch (error) {
      if (onFailure) onFailure(error, message);
      else failures.push(error);
    }
  };
  check('no attribute in the protected popup', (message) =>
    assert.equal(attribute?.value, null, message)
  );
  check('no beacon from the protected popup', (message) => assert.equal(beacon, false, message));
  check('the popup proof failed', () => {
    if (attached.error?.message === PROTECTED) {
      proof = null;
      return;
    }
    assert.equal(attached.error, undefined, `${id}: only the protected refusal is accepted`);
    assert.ok(attached.result?.sessionId, `${id}: a successful attach has a session`);
    assert.equal(report?.diagnosticError, undefined, `${id}: the popup proof completed`);
    assert.equal(report?.afterAttachReply, true);
    for (const answer of [report.target, report.guardedTarget]) {
      assert.equal(answer?.error, undefined);
      assert.equal(answer?.result?.targetInfo?.targetId, popup.targetId);
      assert.equal(answer.result.targetInfo.url, BLANKED);
      assert.equal(answer.result.targetInfo.title, 'blocked');
    }
    assert.equal(report.guardedTree?.error, undefined);
    assert.equal(report.guardedTree?.sessionId, attached.result.sessionId);
    const ownFrame = blankFrame(report.frameTree, popup.targetId);
    const clientFrame = blankFrame(report.guardedTree?.result?.frameTree, popup.targetId);
    assert.equal(clientFrame.loaderId, ownFrame.loaderId, 'both sessions prove the same loader');
    assert.equal(report.guardedDOM?.error, undefined);
    assert.equal(report.guardedDOM?.hasRoot, true);
    for (const answer of [report.harnessAttribute, report.guardedAttribute]) {
      assert.equal(answer?.error, undefined);
      assert.equal(answer?.result?.exceptionDetails, undefined);
      assert.equal(answer?.result?.result?.value, null, 'the blocked popup has no attribute');
    }
    proof = {
      targetId: popup.targetId,
      sessionId: attached.result.sessionId,
      origin: clientFrame.securityOrigin,
    };
  });
  throwFailures(failures, `${id}: popup checks failed`);
  return proof;
}

const about = (child, later) =>
  later.filter((event) => JSON.stringify(event).includes(child.targetId));

function replacement(trigger, child, blank, event) {
  const info = event.params?.targetInfo;
  return Boolean(
    trigger === 'popup' &&
      blank?.targetId === child.targetId &&
      info?.targetId === child.targetId &&
      info.url === BLANKED &&
      (info.title === 'blocked' ||
        (event.method === 'Target.targetInfoChanged' && info.title === SHOWN)) &&
      ['Target.targetCreated', 'Target.targetInfoChanged', 'Target.attachedToTarget'].includes(
        event.method
      ) &&
      (event.method !== 'Target.attachedToTarget' ||
        event.params.sessionId === blank.sessionId ||
        event === blank.refusedAttach)
  );
}

const unexpectedAttachments = (trigger, child, later, blank, before = 0) =>
  later.flatMap((event, index) =>
    event.method === 'Target.attachedToTarget' &&
    JSON.stringify(event).includes(child.targetId) &&
    !replacement(trigger, child, blank, event)
      ? [{ event, ordinal: before + index }]
      : []
  );

const neverAttached = (id, trigger) =>
  `${id}: the protected ${trigger} was never attached to the client`;

export function assertChildEvents(id, trigger, to, child, later, blank = null) {
  const attachments = unexpectedAttachments(trigger, child, later, blank);
  const named = about(child, later);
  const blankContext = (event) => {
    const context = event.params?.context;
    return (
      trigger === 'popup' &&
      blank?.targetId === child.targetId &&
      ['://', 'null'].includes(blank.origin) &&
      Number.isInteger(context?.id) &&
      /^-?\d+\.-?\d+$/.test(context.uniqueId ?? '') &&
      isDeepStrictEqual(event, {
        method: 'Runtime.executionContextCreated',
        params: {
          context: {
            id: context.id,
            origin: blank.origin,
            name: '',
            uniqueId: context.uniqueId,
            auxData: { isDefault: true, type: 'default', frameId: child.targetId },
          },
        },
        sessionId: blank.sessionId,
      })
    );
  };
  assert.deepEqual(
    attachments.map(({ event }) => event),
    [],
    neverAttached(id, trigger)
  );
  assert.ok(
    !named.some((event) => JSON.stringify(event).includes(new URL(to).host)),
    `${id}: no target event shows the protected ${trigger}'s origin (${JSON.stringify(named).slice(0, 400)})`
  );
  const leaks = named.filter((event) => {
    if (blankContext(event)) return false;
    const info = event.params?.targetInfo ?? {};
    const safe = replacement(trigger, child, blank, event);
    return (
      (info.url && info.url !== 'about:blank' && !/^https?:\/\/[^/]+$/.test(info.url) && !safe) ||
      (info.title && info.title !== info.url && info.title !== 'about:blank' && !safe) ||
      /"frame":|"context":|executionContext|STAND/.test(JSON.stringify(event))
    );
  });
  assert.deepEqual(
    leaks.map((event) => event.method),
    [],
    `${id}: events naming the ${trigger}'s target carry no url, title, frame or execution context (${JSON.stringify(leaks).slice(0, 2000)})`
  );
}

export const checksNotifiedBlank = (id, detach) =>
  (detach === 'lagging' && (id === 'C3.popup.vault' || id === 'C3.popup.seven')) ||
  (detach === 'prompt' && id === 'C3.popup.vault');

export function instrumentChildren({ setup, blankUrl }) {
  const { guarded, transportSequence } = window;
  for (const handler of guarded.handlers) guarded.handlers.delete(handler);
  guarded.handled = [];
  if (!setup) return;
  const { handled } = guarded;
  guarded.handlers.add((event, ordinal) => {
    if (event.method !== 'Target.attachedToTarget') return;
    const child = event.params.sessionId;
    const record = {
      child,
      ordinal,
      targetId: event.params.targetInfo?.targetId ?? null,
      notified: transportSequence(),
      finished: null,
      steps: [],
    };
    handled.push(record);
    const step = async (method, params) => {
      const entry = { method, params, id: null, reply: null };
      record.steps.push(entry);
      const asked = guarded.request(method, params, child, 3000);
      entry.id = asked.id;
      entry.reply = await asked.reply;
    };
    const tree =
      blankUrl &&
      child &&
      event.params.targetInfo?.url === blankUrl &&
      event.params.targetInfo.title === 'blocked' &&
      event.params.waitingForDebugger === false
        ? guarded.request('Page.getFrameTree', {}, child, 3000)
        : null;
    void (async () => {
      await step('Page.enable', {});
      await step('Runtime.enable', {});
      for (const [method, params] of setup) await step(method, params);
      await step('Runtime.runIfWaitingForDebugger', {});
      if (tree) record.blankTree = { id: tree.id, reply: await tree.reply };
      record.finished = transportSequence();
    })();
  });
}

export function downstream(methods) {
  const record = { attached: true, from: null, until: null, contiguous: true, commands: [] };
  let open = true;
  return {
    watch(command) {
      if (!open) return;
      if (record.from === null) record.from = command.id - 1;
      else if (command.id !== record.until + 1) record.contiguous = false;
      record.until = command.id;
      if (methods.includes(command.method))
        record.commands.push({ method: command.method, sessionId: command.sessionId });
    },
    stop() {
      open = false;
      return record;
    },
  };
}

const sequence = (n) => Number.isSafeInteger(n) && n >= 0;
const matching = (records, ordinal) => records.filter((record) => record?.ordinal === ordinal);

export function refusalEvidence(
  id,
  targetId,
  notifications,
  records,
  observer,
  registrations,
  read,
  unclassified = 0
) {
  const failures = [];
  const fail = (message) => failures.push(new Error(`${id}: ${message}`));
  const live =
    observer?.attached === true &&
    observer.contiguous === true &&
    sequence(observer.from) &&
    sequence(observer.until) &&
    observer.until > observer.from &&
    Array.isArray(observer.commands);
  if (!live) fail('the downstream observation is incomplete');
  if (read !== 'complete') fail(`the handler read is ${read}`);
  if (unclassified) fail('the popup proof is unavailable for a notification');
  const sessions = new Set();
  const deliveries = new Set();
  let refused = 0;
  for (const { event, ordinal } of notifications) {
    const session = event.params?.sessionId;
    if (
      !targetId ||
      event.params?.targetInfo?.targetId !== targetId ||
      typeof session !== 'string' ||
      !session
    ) {
      fail('the notification cannot be attributed to the child');
      continue;
    }
    sessions.add(session);
    if (!sequence(ordinal) || deliveries.has(ordinal)) {
      fail('the notification has no unique delivery position');
      continue;
    }
    deliveries.add(ordinal);
    const matches = matching(records, ordinal);
    const [record] = matches;
    if (matches.length !== 1 || record.child !== session || record.targetId !== targetId) {
      fail('the notification has no unique matching handler');
      continue;
    }
    if (
      !sequence(record.notified) ||
      !sequence(record.finished) ||
      record.finished < record.notified ||
      (live && (record.notified < observer.from || record.finished > observer.until))
    )
      fail('the observer does not cover the finished handler');
    for (const [index, [method, params]] of registrations.entries()) {
      const step = record.steps?.[2 + index];
      const reply = step?.reply;
      if (
        step?.method === method &&
        isDeepStrictEqual(step.params, params) &&
        Number.isSafeInteger(step.id) &&
        step.id > 0 &&
        reply?.id === step.id &&
        reply.sessionId === session &&
        !Object.hasOwn(reply, 'result') &&
        reply.error?.code === -32000 &&
        typeof reply.error.message === 'string' &&
        reply.error.message.startsWith('slicc: refused: ')
      ) {
        refused += 1;
      } else {
        fail(`the handler has no matching refusal for ${method}`);
      }
    }
  }
  const methods = new Set(registrations.map(([method]) => method));
  const witnessed = Array.isArray(observer?.commands)
    ? observer.commands.filter((cmd) => sessions.has(cmd.sessionId) && methods.has(cmd.method))
        .length
    : 0;
  const forwards = failures.length ? null : witnessed;
  if (witnessed) fail('a matching registration was observed downstream');
  return {
    failures,
    summary: {
      id,
      notifications: notifications.length + unclassified,
      refused,
      forwards,
      ...(unclassified ? { unclassified } : {}),
      ...(forwards === null && witnessed ? { observedAtLeast: witnessed } : {}),
      observer: live ? 'attached' : 'incomplete',
      read,
      complete: failures.length === 0,
    },
  };
}

const LATE = Symbol('late');

async function byDeadline(read, end) {
  const left = end - performance.now();
  if (left <= 0) return LATE;
  let timer;
  try {
    const timeout = new Promise((resolve) => {
      timer = setTimeout(() => resolve(LATE), left);
    });
    const value = await Promise.race([read(), timeout]);
    return performance.now() >= end ? LATE : value;
  } finally {
    clearTimeout(timer);
  }
}

async function handledFor(guard, notifications, end) {
  let records = [];
  try {
    for (;;) {
      const next = await byDeadline(guard.handled, end);
      if (next === LATE) break;
      if (!Array.isArray(next)) return { records, read: 'unreadable' };
      records = next;
      if (
        notifications.every(({ ordinal }) =>
          matching(records, ordinal).some((r) => sequence(r.finished))
        )
      )
        return { records, read: 'complete' };
      const left = end - performance.now();
      await new Promise((resolve) => setTimeout(resolve, Math.min(200, Math.max(0, left))));
      if (left <= 200) break;
    }
    return { records, read: 'late' };
  } catch {
    return { records, read: 'unreadable' };
  }
}

function throwFailures(failures, message) {
  if (failures.length === 1) throw failures[0];
  if (failures.length) throw new AggregateError(failures, message, { cause: failures[0] });
}

export function assertDocumentEvents(id, url, later) {
  assert.ok(
    !JSON.stringify(later).includes(url),
    `${id}: nothing naming the protected document reached the client`
  );
}

function sameNotifiedBlank(popup, report, { event, ordinal }, records) {
  const { sessionId } = event.params;
  const { targetId, openerId } = popup;
  const { browserContextId } = report.target.result.targetInfo;
  const targetInfo = {
    targetId,
    openerId,
    openerFrameId: openerId,
    browserContextId,
    type: 'page',
    attached: true,
    canAccessOpener: true,
    url: BLANKED,
    title: 'blocked',
  };
  const tree = matching(records, ordinal)[0].blankTree;
  return (
    typeof openerId === 'string' &&
    openerId &&
    typeof browserContextId === 'string' &&
    browserContextId &&
    sessionId !== report.harnessAttach.result.sessionId &&
    isDeepStrictEqual(report.target.result.targetInfo, targetInfo) &&
    isDeepStrictEqual(report.guardedTarget.result.targetInfo, targetInfo) &&
    isDeepStrictEqual(event, {
      method: 'Target.attachedToTarget',
      params: { sessionId, targetInfo, waitingForDebugger: false },
    }) &&
    Number.isSafeInteger(tree?.id) &&
    tree.id > 0 &&
    tree.reply?.id === tree.id &&
    tree.reply.sessionId === sessionId &&
    !Object.hasOwn(tree.reply, 'error') &&
    isDeepStrictEqual(tree.reply.result?.frameTree, report.guardedTree.result.frameTree)
  );
}

export async function assertPopupEvents(guard, observer, row) {
  const {
    id,
    detach,
    to,
    url,
    before,
    popup,
    attached,
    report,
    attribute,
    beacon,
    registrations,
    failures = [],
    wait = 20000,
  } = row;
  let primary = failures.length ? `${id}: popup observation failed` : null;
  const remember = (error, label) => {
    primary ??= label;
    failures.push(error);
  };
  const proof = assertPopupOutcome(id, popup, attached, report, attribute, beacon, remember);
  const end = performance.now() + wait;
  const readEvents = async (prefix) => {
    let events;
    try {
      const snapshot = await byDeadline(guard.events, end);
      if (!Array.isArray(snapshot)) throw new Error();
      events = snapshot.slice(before);
      if (prefix && !isDeepStrictEqual(events.slice(0, prefix.length), prefix)) throw new Error();
    } catch {
      observer?.stop();
      const label = `${id}: could not verify the event snapshot`;
      remember(new Error(label), label);
      throw new AggregateError(
        failures,
        `${primary}\n${id} registration evidence unavailable (event snapshot)`,
        { cause: failures[0] }
      );
    }
    try {
      assertDocumentEvents(id, url, events);
    } catch (error) {
      remember(error, error.message);
    }
    return events;
  };
  let later = await readEvents();
  let notifications = unexpectedAttachments('popup', popup, later, proof, before);
  let unexpectedEvidence;
  if (notifications.length) {
    let classified = notifications.filter(
      ({ event }) =>
        proof !== undefined ||
        !replacement(
          'popup',
          popup,
          {
            targetId: popup.targetId,
            sessionId: attached.result?.sessionId ?? event.params?.sessionId,
          },
          event
        )
    );
    const { records, read } = classified.length
      ? await handledFor(guard, classified, end)
      : { records: [], read: 'unavailable' };
    const candidate =
      !failures.length &&
      proof &&
      checksNotifiedBlank(id, detach) &&
      notifications.length === 1 &&
      read === 'complete';
    if (candidate) {
      later = await readEvents(later);
      notifications = unexpectedAttachments('popup', popup, later, proof, before);
      classified = notifications;
    }
    const evidence = refusalEvidence(
      id,
      popup.targetId,
      classified,
      records,
      observer?.stop(),
      registrations,
      read,
      notifications.length - classified.length
    );
    if (
      candidate &&
      !failures.length &&
      evidence.summary.complete &&
      evidence.summary.notifications === 1 &&
      evidence.summary.refused === 1 &&
      evidence.summary.forwards === 0 &&
      sameNotifiedBlank(popup, report, notifications[0], records)
    ) {
      proof.refusedAttach = notifications[0].event;
    } else unexpectedEvidence = evidence;
  }
  try {
    assertChildEvents(id, 'popup', to, popup, later, proof);
  } catch (error) {
    failures.push(error);
  }
  if (unexpectedEvidence) {
    const summary = { ...unexpectedEvidence.summary, detach };
    const headline = [primary, neverAttached(id, 'popup')].filter(Boolean).join('\n');
    throw new AggregateError(
      [...failures, ...unexpectedEvidence.failures],
      `${headline}\n${id} registration evidence ${JSON.stringify(summary)}`,
      { cause: failures[0] }
    );
  }
  throwFailures(failures, `${id}: row checks failed`);
}

export async function finishRow(failures, cleanup) {
  for (const clean of cleanup) {
    try {
      await clean();
    } catch (error) {
      failures.push(error);
    }
  }
  throwFailures(failures, failures[0]?.message);
}
