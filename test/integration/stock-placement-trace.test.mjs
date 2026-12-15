import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { observedPlacement } from './stock-placement-trace.mjs';

const inert = `class Guard {
  constructor(caller) {}
  recordCommand(message) {}
  recordDispatch(message) {}
  stopCasts(command, add) {
    if (add) return this.aggregateTaint.add(command);
    return this.refuse(command);
  }
  refuse(message) { return false; }
  async forward(message, pin) {
    if (!(await this.provePrivateComposite(message, pin))) return this.refuse(message);
    return true;
  }
  async provePrivateComposite(message, pin) {
    const deadline = 1;
    if (!(await this.proveSharedDocument(message, pin, deadline))) return false;
    return true;
  }
  async proveSharedDocument(message, pin, deadline) {
    const current = () => this.live;
    if (!current()) return false;
    const child = this.metadata;
    if (!current() || child?.type !== 'iframe' || child.parentId !== pin.owner) return false;
    const session = this.recipient, enabled = this.ack;
    if (!current() || enabled.error || enabled.sessionId !== session) return false;
    if (this.lateOwnerCheck) return this.lateOwnerCheck();
    return true;
  }
}`;

test('the before-shot recorder anchors to terminal returns in the actual guard without executing it', () => {
  const guard = readFileSync(new URL('../../src/seed/guard.js', import.meta.url), 'utf8');
  const exits = /stockMeter\.terminal\(this,message,pin,"([a-z-]+)"/g;
  const stages = [...observedPlacement(guard).matchAll(exits)].map((m) => m[1]);
  assert.deepEqual(stages, [
    'entry',
    'child-metadata',
    'parent-metadata',
    'child-session-set',
    'child-enable',
    'child-tree',
    'child-tree',
    'shared-document',
  ]);
});

const tracked = observedPlacement(inert);
function setup() {
  const tickets = new WeakMap(),
    caller = {},
    message = { method: 'Page.captureScreenshot', id: 7, sessionId: 'synthetic-parent' };
  const ticket = { before: { id: message.id, session: message.sessionId } };
  tickets.set(caller, ticket);
  const Guard = runInNewContext(tracked + '\nGuard', { stockPlacementTickets: tickets });
  const g = new Guard(caller);
  const retired = { session: 'old', retired: true },
    issued = { session: 'issued' };
  const document = { id: 'kid', loader: 'doc', url: 'fixture' };
  const observed = { ...document, origin: 'fixture' };
  const pin = {
    target: 'kid',
    owner: 'parent',
    document,
    observed,
    picture: { retired, issued },
    first: { loader: 'root' },
    nav: { session: 'guardian' },
    guardian: {},
    members: new Map([
      [retired, false],
      [issued, true],
    ]),
  };
  Object.assign(g, {
    aggregateTaint: new WeakSet(),
    finished: new WeakSet(),
    privateCompositeReads: new WeakMap(),
    aggregateBranches: new Map(),
    placements: new Map(),
    scopes: new Map([
      [
        'kid',
        { loader: 'doc', bindingLoaders: new Map([['kid', 'doc']]), placementDocument: observed },
      ],
      ['parent', { loader: 'root' }],
    ]),
    proofCommits: new Map(),
    sessions: new Map(),
    retiredTargets: new Set(),
    targets: new Map(),
    ownOrigins: new Map(),
    workerOrigins: new Set(),
    proofEpoch: new Map(),
    gone: new Set(['old']),
    detachedSessions: new Set(['old']),
    live: true,
    metadata: { type: 'iframe', parentId: pin.owner },
    recipient: issued.session,
    ack: { sessionId: issued.session },
  });
  g.privateCompositeReads.set(message, { documents: new Map([[pin.target, pin]]) });
  g.recordCommand(message);
  return { g, ticket, pin, message, issued };
}

for (const change of ['none', 'live member retired', 'scope loader lost', 'classification threw'])
  test('the first actual taint is retained on a commitless picture: ' + change, () => {
    const { g, ticket, issued, message } = setup();
    if (change === 'live member retired') issued.retired = true;
    if (change === 'scope loader lost') delete g.scopes.get('kid').loader;
    if (change === 'classification threw')
      g.scopes.get = () => {
        throw new Error('not for publication');
      };
    assert.equal(g.stopCasts(message, true), g.aggregateTaint);
    const first = ticket.taint;
    assert.ok(first && Number.isFinite(first.at));
    assert.match(first.site, /^stopCasts@\d+:\d+$/);
    assert.equal(first.action, 'taint-set');
    const expected = {
      'live member retired': 'retired-or-detached',
      'scope loader lost': 'loader-absent',
    };
    assert.deepEqual([...first.causes], [expected[change] ?? 'other-or-unmeasured']);
    assert.equal(g.stopCasts(message, true), g.aggregateTaint);
    assert.equal(g.stopCasts(message, false), false);
    assert.strictEqual(ticket.taint, first);
    assert.ok(ticket.refusal.tainted);
  });

test('first seeing a tainted request at refusal does not backdate a taint receipt', () => {
  const { g, message, ticket } = setup();
  g.aggregateTaint.add(message);
  g.stopCasts(message, true);
  g.stopCasts(message, false);
  assert.equal(ticket.taint, undefined);
  assert.equal(ticket.refusal.tainted, true);
  assert.ok(Number.isFinite(ticket.refusal.at));
});

for (const mode of ['entry', 'metadata', 'enable', 'owner', 'success', 'already dispatched'])
  test('the matched before-shot reports only its terminal admission failure: ' + mode, async () => {
    const { g, message, ticket, pin } = setup();
    const other = { ...message, id: message.id + 1 };
    g.recordCommand(other);
    g.live = false;
    assert.equal(await g.forward(other, pin), false);
    assert.equal(ticket.refusal, undefined);
    g.live = mode !== 'entry';
    if (mode === 'metadata') g.metadata = undefined;
    if (mode === 'enable' || mode === 'already dispatched')
      g.ack = { error: { message: 'private error' } };
    if (mode === 'owner') g.lateOwnerCheck = () => false;
    if (mode === 'already dispatched') g.recordDispatch(message);
    assert.equal(await g.forward(message, pin), mode === 'success');
    const failure = ticket.refusal?.admissionFailure;
    if (mode === 'success' || mode === 'already dispatched')
      return assert.equal(failure, undefined);
    const stage = {
      entry: 'entry',
      metadata: 'child-metadata',
      enable: 'child-enable',
      owner: 'shared-document',
    }[mode];
    assert.deepEqual(
      { ...failure },
      {
        stage,
        role: mode === 'enable' ? 'published' : 'unmeasured',
        reason: mode === 'entry' ? 'not-current' : 'unmeasured',
      }
    );
  });
