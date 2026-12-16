import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { beforeEvidence, observedPlacement } from './stock-placement-trace.mjs';

const inert = `class Guard {
  constructor(caller) {}
  recordCommand(message) {}
  recordDispatch(message) {}
  receivedEvidence(message, was) {}
  commitFrame() {
    return this.documentVersion++;
  }
  recordDocument() {
    return { version: ++this.documentVersion };
  }
  destroyed(message) {
    const targetId = message.params?.targetId;
    this.documentVersion++;
    this.targets.delete(targetId);
  }
  stopCasts(command, add) {
    if (add) return this.checkPendingComposite(command) && this.aggregateTaint.add(command);
    return this.refuse(command);
  }
  checkPendingComposite(message) {
    for (const pin of this.privateCompositeReads.get(message).documents.values())
      if (!this.sharedDocumentCurrent(pin)) return true;
    return !this.confirmed;
  }
  sharedDocumentCurrent(pin) {
    if (pin.lost || this.revision !== pin.parentRevision) return false;
    return this.sharedMembersCurrent(pin);
  }
  sharedMembersCurrent(pin) {
    for (const edge of pin.members.keys())
      if (edge.retired && edge !== pin.picture.retired) return false;
    return true;
  }
  privateTreeMatches(reply, edge) {
    return !reply.error && reply.sessionId === edge.session;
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
  async proveSharedDocument(message, pin, deadline, checking = false) {
    const current = () => this.live && this.sharedDocumentCurrent(pin);
    if (!current()) return false;
    const child = this.metadata;
    if (!current() || child?.type !== 'iframe' || child.parentId !== pin.owner) return false;
    const session = this.recipient, enabled = this.ack;
    if (!current() || enabled.error || enabled.sessionId !== session) return false;
    const reply = this.tree;
    if ((checking && !this.sameCompositeTree(pin, session, reply)) || !current() || !this.privateTreeMatches(reply, { session })) return false;
    if (this.lateOwnerCheck) return this.lateOwnerCheck();
    return true;
  }
}`;

function at(text) {
  const lines = inert.slice(0, inert.indexOf(text)).split('\n');
  assert.equal(inert.indexOf(text), inert.lastIndexOf(text), text);
  return lines.length + ':' + lines.at(-1).length;
}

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
    tree: { sessionId: issued.session },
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

test('the before-shot recorder samples the shared-document predicates and the backend answer of the actual guard', () => {
  const guard = readFileSync(new URL('../../src/seed/guard.js', import.meta.url), 'utf8');
  const built = observedPlacement(guard);
  for (const [subject, name] of [
    ['pin', 'sharedDocumentCurrent'],
    ['pin', 'sharedMembersCurrent'],
    ['pin', 'sharedParentRevision'],
    ['pin', 'matchingChildEvidence'],
    ['pin', 'proveSharedDocument'],
    ['pin', 'confirmPictureOwner'],
    ['picture', 'pictureCurrent'],
    ['picture', 'pictureVersionCurrent'],
    ['snapshot', 'singlePictureOwner'],
    ['message', 'checkPendingComposite'],
    ['message', 'pendingReplyDenied'],
    ['message', 'pendingChildRefresh'],
  ])
    assert.ok(built.includes(`stockMeter.sample(this,${subject},"${name}",`), name);
  assert.equal(built.split('stockMeter.replied(this,was,message);').length, 2);
  const updates = guard.match(/\+\+this\.documentVersion|this\.documentVersion\+\+/g).length;
  assert.ok(updates > 0);
  assert.equal(built.split('stockMeter.bump(this,').length - 1, updates);
  assert.ok(built.includes('stockMeter.sample(this,frame,"notePicturePageCommit",'));
  const require = createRequire(import.meta.resolve('monocart-coverage-reports'));
  assert.doesNotThrow(() =>
    require('acorn').parse(built, { ecmaVersion: 'latest', sourceType: 'module' })
  );
});

const plain = (value) => JSON.parse(JSON.stringify(value));

const located = (flags) =>
  Object.values(flags).every(
    ([site, value, ...rest]) =>
      /^\d+:\d+$/.test(site) && typeof value === 'boolean' && rest.length === 0
  );

for (const change of ['parent revision', 'member retired', 'current'])
  test('the first taint records the deciding shared-document predicate: ' + change, () => {
    const { g, ticket, issued, message } = setup();
    if (change === 'parent revision') g.revision = {};
    if (change === 'member retired') issued.retired = true;
    if (change === 'current') g.confirmed = true;
    const tainted = g.stopCasts(message, true);
    if (change === 'current') {
      assert.equal(tainted, false);
      return assert.equal(ticket.taint, undefined);
    }
    assert.equal(tainted, g.aggregateTaint);
    const { command, documents } = plain(ticket.taint.checks);
    assert.deepEqual(command.checkPendingComposite, [
      at('this.sharedDocumentCurrent(pin)) return true'),
      false,
    ]);
    assert.equal(documents.length, 1);
    const [{ pin, picture }] = documents;
    assert.deepEqual(picture, {});
    assert.ok(located(command) && located(pin));
    const revision = at('this.revision !== pin.parentRevision');
    if (change === 'parent revision') {
      assert.deepEqual(pin.sharedDocumentCurrent, [revision, true]);
      return assert.equal(pin.sharedMembersCurrent, undefined);
    }
    assert.deepEqual(pin.sharedDocumentCurrent, [revision, false]);
    assert.deepEqual(pin.sharedMembersCurrent, [at('edge !== pin.picture.retired'), true]);
  });

for (const mode of ['parent revision', 'published tree'])
  test(
    'the matched before-shot admission failure records its deciding predicate: ' + mode,
    async () => {
      const { g, message, ticket, pin } = setup();
      if (mode === 'parent revision') g.revision = {};
      if (mode === 'published tree') g.tree = { sessionId: 'elsewhere' };
      assert.equal(await g.forward(message, pin), false);
      const { admissionFailure } = ticket.refusal;
      const admissionChecks = plain(ticket.refusal.admissionChecks);
      const [{ pin: checked }] = admissionChecks.documents;
      assert.ok(located(checked));
      if (mode === 'parent revision') {
        assert.deepEqual(
          { ...admissionFailure },
          { stage: 'entry', role: 'unmeasured', reason: 'not-current' }
        );
        assert.deepEqual(checked.sharedDocumentCurrent, [
          at('this.revision !== pin.parentRevision'),
          true,
        ]);
        return assert.deepEqual(checked.proveSharedDocument, [
          at('current()) return false;\n    const child'),
          false,
        ]);
      }
      assert.deepEqual(
        { ...admissionFailure },
        { stage: 'child-tree', role: 'published', reason: 'unmeasured' }
      );
      assert.deepEqual(checked.proveSharedDocument, [
        at('this.privateTreeMatches(reply, { session })'),
        false,
      ]);
      assert.deepEqual(admissionChecks.tree, [at('reply.sessionId === edge.session'), false]);
      assert.equal(admissionChecks.owner, null);
    }
  );

for (const mode of ['image', 'refused first', 'unrelated'])
  test(
    'the matched before-shot records only the arrival of its first backend answer: ' + mode,
    () => {
      const { g, message, ticket } = setup();
      const image = 'synthetic-backend-image';
      if (mode === 'refused first') g.finished.add(message);
      const was = mode === 'unrelated' ? { ...message } : message;
      const reply = { id: message.id, sessionId: message.sessionId };
      g.receivedEvidence({ ...reply, result: { data: image } }, was);
      g.receivedEvidence({ ...reply, error: { message: 'later' } }, was);
      if (mode === 'unrelated') return assert.equal(ticket.guardInbound, undefined);
      const { at: when, ...seen } = ticket.guardInbound;
      assert.ok(Number.isFinite(when));
      assert.deepEqual(seen, { error: false, image: true, refused: mode === 'refused first' });
      assert.ok(!JSON.stringify(ticket).includes(image));
    }
  );

const legacy = {
  dispatchRecorded: true,
  dispatchAt: 100,
  timeout: null,
  taintAfterDispatchMs: null,
  taintAfterObservedTimeoutMs: null,
};

test('a matched before-shot keeps its earlier summary and adds no predicate or guard-inbound field', () => {
  assert.equal(beforeEvidence(null, false), null);
  const guardInbound = { at: 130, error: false, image: true, refused: false };
  assert.deepEqual(beforeEvidence({ ...legacy, taint: null, refusal: null, guardInbound }, false), {
    ...legacy,
    taint: null,
    refusal: null,
  });
  const taint = { at: 110, site: 's', action: 'taint-set', causes: ['c'], checks: { tree: null } };
  const refusal = { site: 'r', at: 111, admissionChecks: { owner: null }, tainted: true };
  const silent = beforeEvidence({ ...legacy, taint, refusal, guardInbound }, false);
  assert.deepEqual(silent, {
    ...legacy,
    taint: { at: 110, site: 's', action: 'taint-set', causes: ['c'] },
    refusal: { site: 'r', at: 111, tainted: true },
  });
  assert.ok(!/checks|guardInbound/i.test(JSON.stringify(silent)));
});

test('an unmatched before-shot adds its predicate samples and the guard-inbound timing', () => {
  const guardInbound = { at: 130, error: true, image: false, refused: true };
  const taint = { at: 110, checks: { tree: null } };
  const report = { ...legacy, taint, refusal: null, guardInbound };
  assert.deepEqual(beforeEvidence(report, true), { ...report, guardInboundAfterDispatchMs: 30 });
  assert.equal(
    beforeEvidence({ ...legacy, dispatchAt: null, taint, refusal: null, guardInbound }, true)
      .guardInboundAfterDispatchMs,
    null
  );
  assert.equal(
    beforeEvidence({ ...report, guardInbound: null }, true).guardInboundAfterDispatchMs,
    null
  );
});

for (const mode of ['after the pin', 'before the pin', 'none', 'overflow'])
  test(
    'the first taint counts the document-version moves after the pinned picture: ' + mode,
    () => {
      const { g, ticket, issued, message, pin } = setup();
      g.documentVersion = 4;
      if (mode === 'before the pin') g.commitFrame();
      pin.picture.version = g.documentVersion;
      const was = g.documentVersion;
      if (mode === 'after the pin' || mode === 'before the pin') {
        assert.equal(g.commitFrame(), was);
        assert.equal(g.recordDocument().version, was + 2);
      }
      if (mode === 'overflow') for (let i = 0; i < 40; i++) g.commitFrame();
      assert.equal(g.documentVersion - was, { none: 0, overflow: 40 }[mode] ?? 2);
      issued.retired = true;
      g.stopCasts(message, true);
      const [{ versionMoves }] = plain(ticket.taint.checks).documents;
      const commit = 'commitFrame@' + at('this.documentVersion++;\n  }'),
        record = 'recordDocument@' + at('++this.documentVersion');
      const expected = {
        none: { count: 0, sites: [], truncated: false, ends: [] },
        overflow: { count: 40, sites: [commit], truncated: true, ends: [] },
      };
      assert.deepEqual(
        versionMoves,
        expected[mode] ?? { count: 2, sites: [commit, record], truncated: false, ends: [] }
      );
    }
  );

test('the first taint classifies a target ended after the pinned picture without its identifier', () => {
  const { g, ticket, issued, message, pin } = setup();
  g.documentVersion = 0;
  g.publishedInfo = new Map([['parent', {}]]);
  g.hints = new Map([['helper', { params: { targetInfo: { type: 'webview' } } }]]);
  g.targets.set('parent', { info: { type: 'page' } });
  g.targets.set('kid', { info: { type: 'iframe' } });
  g.targets.set('late', { info: { type: 'service_worker' } });
  g.destroyed({ method: 'Target.targetDestroyed', params: { targetId: 'early' } });
  pin.picture.version = g.documentVersion;
  for (const targetId of ['parent', 'kid', 'helper', 'gone', 'late'])
    g.destroyed({ method: 'Target.targetDestroyed', params: { targetId } });
  assert.ok(!g.targets.has('kid'));
  issued.retired = true;
  g.stopCasts(message, true);
  const [{ versionMoves }] = plain(ticket.taint.checks).documents;
  assert.deepEqual(versionMoves, {
    count: 5,
    sites: ['destroyed@' + at('this.documentVersion++;\n    this.targets')],
    truncated: false,
    ends: [
      { type: 'page', relation: 'owner', published: true },
      { type: 'iframe', relation: 'child', published: false },
      { type: 'other', relation: 'other', published: false },
      { type: 'unknown', relation: 'other', published: false },
    ],
  });
  const text = JSON.stringify(ticket.taint);
  for (const id of ['parent', 'kid', 'helper', 'gone', 'late', 'early'])
    assert.ok(!text.includes('"' + id + '"'), id);
});
