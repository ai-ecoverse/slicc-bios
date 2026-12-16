import { test } from 'node:test';
import { errorFrame, failed, flush, plainFrame, protocol } from './guard-ordering-fixture.mjs';
import {
  guardProtected as stateGuard,
  failed as stateFailed,
  ordinary as stateOrdinary,
  plainFrame as statePlain,
  protocol as stateProtocol,
} from './guard-state-fixture.mjs';

function spy(wire, label) {
  const g = wire.inner ? wire.inner() : wire.captured;
  const refuse = g.refuse.bind(g);
  const seen = [];
  g.refuse = (command, ...rest) => {
    if (
      command?.id < 2 ** 30 &&
      ['DOM.getDocument', 'Page.captureScreenshot', 'Input.dispatchMouseEvent'].includes(command?.method)
    ) {
      const names = (new Error().stack ?? '')
        .split('\n')
        .slice(2, 9)
        .map((line) => line.trim().split(' ')[1] ?? '?');
      seen.push(`${command.method}:${names.join('<')}`);
    }
    return refuse(command, ...rest);
  };
  const hits = new Set();
  for (const name of [
    'aggregateDenied',
    'pendingSurface',
    'replyLocked',
    'pageAnswer',
    'endedAnswer',
    'unplacedRemoteOwner',
    'paintPlacementPending',
    'aggregateBlocked',
    'checkPendingComposite',
    'lostShotLocation',
    'issuedProtected',
    'extensionGate',
    'pageCheck',
    'documentRefusal',
    'unsafeContent',
    'errorDocument',
    'precheck',
    'check',
    'debuggerReplyLocked',
    'contentStillUnsafe',
  ]) {
    const original = g[name];
    if (typeof original !== 'function') continue;
    g[name] = function (...args) {
      const value = original.apply(this, args);
      const note = (result) => {
        if (result) hits.add(`${name}=${typeof result === 'string' ? result.slice(16, 40) : 'true'}`);
        return result;
      };
      return value && typeof value.then === 'function' ? value.then(note) : note(value);
    };
  }
  return () =>
    console.log(`FRAME-DIAG-STACK ${label} ${JSON.stringify({ seen, hits: [...hits] })}`);
}

function facts(wire, label, parentId, childId) {
  const g = wire.inner ? wire.inner() : wire.captured;
  const child = g.scopes.get(childId);
  const parent = g.scopes.get(parentId);
  const root = child?.root;
  console.log(
    `FRAME-DIAG-FACTS ${label} ${JSON.stringify({
      placed: [...g.placedChildren(parentId)].length,
      childParent: child?.parent === parentId,
      placement: g.placements.get(child?.sessionId) === childId,
      treeHasChild: Boolean(parent?.treeFrames?.has(childId) || parent?.treeFrames?.has(root)),
      treeSize: parent?.treeFrames?.size,
      parentFramesHasChild: Boolean(parent?.frames?.has(childId) || parent?.frames?.has(root)),
      clientSessions: [...g.sessions].filter(([, e]) => e.targetId === childId).length,
      hostUnderParent: Boolean(g.hostDocuments.get(parentId)?.has(root ?? childId)),
      hostUnderChild: Boolean(g.hostDocuments.get(childId)?.has(root ?? childId)),
      ownOriginChild: g.ownOrigin(childId),
      ownOriginFrame: g.ownOriginsPositive?.(root) ?? g.ownOrigins.get(root ?? childId)?.positive,
      hostLiveParent: g.hostLive(parentId, root ?? childId),
      provenError: g.provenErrorChild(childId),
      childReady: child?.ready,
      local: g.pageLocked(parentId, undefined, undefined, 'local'),
      painted: g.pageLocked(parentId, undefined, undefined, 'painted'),
      strict: g.pageLocked(parentId),
      mixed: g.mixedRoot(`client-${parentId}`) !== undefined,
    })}`
  );
}

for (const distinct of [false, true]) {
  test(`diag error tree ${distinct}`, async (t) => {
    const wire = protocol(t);
    const parentRoot = distinct ? 'physical-tree-parent' : 'tree-parent';
    const childRoot = distinct ? 'physical-tree-child' : 'tree-child';
    wire.target('tree-parent', 'page', plainFrame(parentRoot));
    const parentSession = await wire.attach('tree-parent');
    const child = wire.target('tree-child', 'iframe', errorFrame(childRoot, parentRoot), 'tree-parent');
    child.info.url = failed;
    wire.sessions.set('tree-placement', 'tree-child');
    wire.emit({
      method: 'Target.attachedToTarget',
      sessionId: 'guard-tree-parent',
      params: { sessionId: 'tree-placement', targetInfo: child.info, waitingForDebugger: false },
    });
    await flush();
    await flush();
    const done = spy(wire, `error-tree-${distinct}`);
    await wire.send('Runtime.evaluate', { expression: 'document.title' }, parentSession);
    facts(wire, `error-tree-${distinct}`, 'tree-parent', 'tree-child');
    for (const method of ['DOM.getDocument', 'Page.captureScreenshot', 'Input.dispatchMouseEvent']) {
      const mark = wire.sent.length;
      const answer = await wire.send(method, { nodeId: 1, type: 'mousePressed', x: 1, y: 1 }, parentSession);
      console.log(
        `FRAME-DIAG-SEND error-tree-${distinct} ${method} ${JSON.stringify({
          refused: Boolean(answer.error),
          forwarded: wire.clients(mark).some((m) => m.method === method),
        })}`
      );
    }
    done();
  });
}

for (const [label, original, replacement] of [
  ['swap-none', null, null],
  ['swap-old', 'protected-document', 'protected-document'],
  ['swap-new', 'protected-document', 'ordinary-replacement'],
]) {
  test(`diag ${label}`, async (t) => {
    let captured;
    const wire = stateProtocol(t, (raw, own) => {
      raw.captureGuard = (instance) => {
        captured = instance;
      };
      return stateGuard(raw, own);
    });
    Object.defineProperty(wire, 'captured', { get: () => captured });
    wire.target('swap-boundary-owner', 'page', {
      ...statePlain('swap-boundary-root'),
      loaderId: 'owner-document',
    });
    const session = await wire.attach('swap-boundary-owner');
    const frame = statePlain('swap-boundary-child', 'swap-boundary-root');
    const child = wire.target(frame.id, 'iframe', frame);
    await wire.attach(frame.id);
    child.tree.frame = {
      ...frame,
      url: stateFailed,
      securityOrigin: new URL(stateFailed).origin,
      ...(original ? { loaderId: original } : {}),
    };
    wire.emit({
      method: 'Page.frameNavigated',
      sessionId: 'guard-swap-boundary-child',
      params: { frame: child.tree.frame },
    });
    await flush();
    facts(wire, `${label}-before`, 'swap-boundary-owner', 'swap-boundary-child');
    child.tree.frame = {
      ...frame,
      url: `${stateOrdinary}?replacement`,
      ...(replacement ? { loaderId: replacement } : {}),
    };
    wire.emit({
      method: 'Page.frameDetached',
      sessionId: 'guard-swap-boundary-owner',
      params: { frameId: frame.id, reason: 'swap' },
    });
    await flush();
    facts(wire, `${label}-after`, 'swap-boundary-owner', 'swap-boundary-child');
    const done = spy(wire, label);
    for (const method of ['Page.captureScreenshot', 'DOM.getDocument']) {
      const answer = await wire.send(method, {}, session);
      console.log(`FRAME-DIAG-SEND ${label} ${method} ${answer.error ? 'refused' : 'answered'}`);
    }
    done();
  });
}
