import { test } from 'node:test';
import { PROTECTED, UNGUARDED } from '../../src/seed/guard.js';
import { errorFrame, failed, flush, plainFrame, protocol } from './guard-ordering-fixture.mjs';

const name = (value) =>
  value === null || value === undefined
    ? 'none'
    : value === PROTECTED
      ? 'PROTECTED'
      : value === UNGUARDED
        ? 'UNGUARDED'
        : typeof value === 'string'
          ? value.slice(0, 60)
          : typeof value;

async function probe(label, wire, parentId, parentSession, childId) {
  const g = wire.inner();
  const child = g.scopes.get(childId);
  const facts = {
    placed: [...g.placedChildren(parentId)],
    childParent: child?.parent === parentId,
    childSession: child?.sessionId !== undefined,
    placement: g.placements.get(child?.sessionId) === childId,
    gone: g.gone.has(child?.sessionId),
    targetType: g.targets.get(childId)?.type ?? 'none',
    childReady: child?.ready,
    childRoot: child?.root !== undefined,
    provenError: g.provenErrorChild(childId),
    parentOwners: g.scopes.get(parentId)?.ownersReady,
    local: g.pageLocked(parentId, undefined, undefined, 'local'),
    painted: g.pageLocked(parentId, undefined, undefined, 'painted'),
    strict: g.pageLocked(parentId),
    ownOrigin: g.ownOrigin(parentId),
    mixedRoot: g.mixedRoot(parentSession) !== undefined,
  };
  const message = { id: 9_000_001, method: 'DOM.getDocument', params: {}, sessionId: parentSession };
  const steps = {};
  for (const [step, run] of [
    ['document', () => g.documentRefusal(message)],
    ['prelude', () => g.prelude(parentSession, 'DOM.getDocument')],
    ['frameRefused', () => g.frameRefused(parentSession)],
    ['admitContent', () => g.admitContent(message)],
    ['recover', () => g.recover(message)],
    ['pageCheck', () => g.pageCheck('DOM.getDocument', parentSession)],
    ['check', () => g.check(message)],
  ]) {
    try {
      const value = await run();
      steps[step] = typeof value === 'boolean' ? value : name(value);
    } catch (error) {
      steps[step] = `threw ${error?.constructor?.name}`;
    }
  }
  const mark = wire.sent.length;
  const answer = await wire.send('DOM.getDocument', {}, parentSession);
  console.log(
    `FRAME-DIAG ${label} ${JSON.stringify({
      facts,
      steps,
      answer: answer.error ? name(answer.error.message) : 'answered',
      forwarded: wire.clients(mark).some((m) => m.method === 'DOM.getDocument'),
    })}`
  );
}

test('diag error tree', async (t) => {
  const wire = protocol(t);
  wire.target('tree-parent', 'page', plainFrame('tree-parent'));
  const parentSession = await wire.attach('tree-parent');
  const child = wire.target('tree-child', 'iframe', errorFrame('tree-child', 'tree-parent'), 'tree-parent');
  child.info.url = failed;
  wire.sessions.set('tree-placement', 'tree-child');
  wire.emit({
    method: 'Target.attachedToTarget',
    sessionId: 'guard-tree-parent',
    params: { sessionId: 'tree-placement', targetInfo: child.info, waitingForDebugger: false },
  });
  await flush();
  await flush();
  await probe('error-tree', wire, 'tree-parent', parentSession, 'tree-child');
});
