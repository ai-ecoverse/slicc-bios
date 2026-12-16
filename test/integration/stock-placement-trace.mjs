import { createRequire } from 'node:module';

function placementCauses(guard, pin, causes) {
  const { target, owner, commit, document: doc, observed } = pin;
  const scope = guard.scopes.get(target),
    next = guard.proofCommits.get(target);
  const root = scope?.placementDocument;
  if (
    guard.retiredTargets.has(target) ||
    guard.retiredTargets.has(owner) ||
    pin.nav.retired ||
    pin.guardian.retired ||
    [...pin.members.keys()].some(
      (e) =>
        e !== pin.picture?.retired &&
        (e.retired || guard.gone.has(e.session) || guard.detachedSessions.has(e.session))
    )
  )
    causes.add('retired-or-detached');
  if (
    guard.targets.get(target)?.guarded ||
    scope?.knownProtectedOwner ||
    scope?.privateProtected ||
    guard.ownOrigins.get(doc.id)?.positive ||
    guard.workerOrigins.has(target)
  )
    causes.add('protected');
  if (
    [next?.loader, scope?.loader, scope?.bindingLoaders?.get(doc.id), root?.loader].some(
      (v) => v && v !== doc.loader
    )
  )
    causes.add('loader-changed');
  if (
    (commit?.loader && !next?.loader) ||
    !scope?.loader ||
    !root?.loader ||
    !scope.bindingLoaders?.get(doc.id)
  )
    causes.add('loader-absent');
  if ((root?.url && root.url !== doc.url) || (root?.origin && root.origin !== observed.origin))
    causes.add('url-or-origin-changed');
  if (
    guard.proofEpoch.get(owner) !== pin.parentEpoch ||
    guard.scopes.get(owner)?.loader !== pin.first.loader
  )
    causes.add('parent-changed-or-missing');
}

function edgeFlags(guard, obs, e, caller, publicChild, group, flags) {
  if (!obs.ordinals.has(e)) obs.ordinals.set(e, ++obs.next);
  const entry = guard.sessions.get(e.session),
    scope = guard.scopes.get(e.target),
    nav = guard.navs.get(e.target);
  return {
    edge: obs.ordinals.get(e),
    group,
    callerParent: e.outer === caller,
    observedChildTarget: publicChild ? e.target === publicChild.target : null,
    observedChildSession: publicChild ? e.session === publicChild.session : null,
    required: e.required === true,
    placed: !!e.placed,
    retired: !!e.retired,
    replaced: !!e.replaced,
    publicParent: !!e.parent,
    publishedChild: !!entry?.published,
    publishedEdge: entry?.publishedAggregate === e,
    privateChild: guard.placements.get(e.session) === e.target,
    independentGuardian: !!nav?.session && nav.session !== e.session,
    parentLoader: !!e.loader,
    childScopeLoader: !!scope?.loader,
    guardianCommitLoader: !!guard.proofCommits.get(e.target)?.loader,
    publicChildFrame: !!entry?.frameId,
    knownFrameLoader: !!entry?.frameId && !!guard.frameLoaders.get(entry.frameId),
    checks: flags(e),
    entryChecks: flags(entry),
    scopeChecks: flags(scope),
    ownerScopeChecks: flags(guard.scopes.get(e.owner)),
  };
}

function placementMeter(tickets, causesFor, describeEdge) {
  const observers = new WeakMap();
  function sample(guard, key, name, line, value) {
    try {
      const obs = observers.get(guard);
      if (obs) obs.latest[name] = [line, Boolean(value)];
      if (obs && key && typeof key === 'object') {
        const flags = obs.seen.get(key) ?? {};
        flags[name] = [line, Boolean(value)];
        obs.seen.set(key, flags);
      }
    } catch {}
    return value;
  }
  function bind(guard, caller) {
    try {
      const ticket = tickets?.get(caller);
      if (ticket)
        observers.set(guard, {
          ticket,
          seen: new WeakMap(),
          latest: {},
          bumps: [],
          ordinals: new WeakMap(),
          next: 0,
        });
    } catch {}
  }
  const kinds = ['page', 'iframe', 'worker', 'shared_worker', 'service_worker', 'other'];
  function ended(pin, end) {
    if (!end) return null;
    let relation = 'other';
    if (end.target === pin.owner) relation = 'owner';
    else if (end.target === pin.target) relation = 'child';
    return { type: end.type, relation, published: end.published };
  }
  function moves(guard, obs, pin) {
    const from = pin.picture?.version;
    if (!Number.isInteger(from) || !Number.isInteger(guard.documentVersion)) return null;
    const later = obs.bumps.filter((b) => b.to > from);
    return {
      count: guard.documentVersion - from,
      sites: [...new Set(later.map((b) => b.site))].slice(0, 8),
      truncated: later.length < guard.documentVersion - from,
      ends: later
        .filter((b) => b.end)
        .slice(0, 4)
        .map((b) => ended(pin, b.end)),
    };
  }
  function checks(guard, obs, m, pins) {
    const flags = (key) => ({ ...(key && obs.seen.get(key)) });
    return {
      command: flags(m),
      documents: [...(pins ?? [])].slice(0, 2).map((pin) => ({
        pin: flags(pin),
        picture: flags(pin.picture),
        versionMoves: moves(guard, obs, pin),
      })),
      tree: obs.latest.privateTreeMatches ?? null,
      owner: obs.latest.singlePictureOwner ?? null,
      pageCommit: obs.latest.notePicturePageCommit ?? null,
    };
  }
  function bump(guard, site, value, target) {
    try {
      const obs = observers.get(guard);
      if (obs) {
        let end;
        if (typeof target === 'string') {
          const info =
            guard.targets.get(target)?.info ??
            guard.hints?.get(target)?.params?.targetInfo ??
            guard.publishedInfo?.get(target)?.info;
          const type = info?.type;
          end = {
            target,
            type: type === undefined ? 'unknown' : kinds.includes(type) ? type : 'other',
            published: !!guard.publishedInfo?.has(target),
          };
        }
        obs.bumps.push({ site, to: guard.documentVersion, end });
        if (obs.bumps.length > 32) obs.bumps.shift();
      }
    } catch {}
    return value;
  }
  function replied(guard, was, message) {
    try {
      const obs = observers.get(guard);
      if (!obs || !was || obs.command !== was || obs.ticket.guardInbound) return;
      obs.ticket.guardInbound = {
        at: Date.now(),
        error: !!message.error,
        image: typeof message.result?.data === 'string' && message.result.data.length > 0,
        refused: guard.finished.has(was),
      };
    } catch {}
  }
  function claim(guard, m) {
    try {
      const obs = observers.get(guard),
        wanted = obs?.ticket.before;
      if (
        !wanted ||
        obs.command ||
        m.method !== 'Page.captureScreenshot' ||
        m.id !== wanted.id ||
        m.sessionId !== wanted.session
      )
        return;
      obs.command = m;
      obs.ticket.seen = true;
    } catch {}
  }
  function sent(guard, m) {
    try {
      const obs = observers.get(guard);
      if (obs && obs.command === m) {
        obs.ticket.dispatched = true;
        obs.ticket.dispatchAt ??= Date.now();
      }
    } catch {}
  }
  function taint(added, value, guard, m, site) {
    try {
      const obs = observers.get(guard);
      if (!obs || obs.command !== m || obs.ticket.taint || !added) return value;
      const record = { at: Date.now(), site, action: 'taint-set', causes: ['other-or-unmeasured'] };
      obs.ticket.taint = record;
      const causes = new Set();
      const pending = guard.pendingCompositeReplies?.get(m);
      const documents = [
        ...(pending?.documents ?? guard.privateCompositeReads.get(m)?.documents?.values() ?? []),
      ];
      record.checks = checks(guard, obs, m, documents);
      for (const pin of documents) causesFor(guard, pin, causes);
      if (site.startsWith('checkPendingComposite@')) causes.add('recheck-unconfirmed');
      if (causes.size) record.causes = [...causes];
    } catch {}
    return value;
  }
  function terminal(guard, m, pin, stage, reason, session) {
    try {
      const obs = observers.get(guard);
      if (
        !obs ||
        obs.command !== m ||
        obs.ticket.dispatched ||
        obs.ticket.refusal ||
        obs.failure ||
        !pin.picture ||
        guard.privateCompositeReads.get(m)?.documents.get(pin.target) !== pin
      )
        return;
      let role = 'unmeasured';
      if (stage === 'child-enable' || stage === 'child-tree') {
        if (session === pin.nav.session) role = 'guardian';
        else if (session === pin.picture.issued.session) role = 'published';
        else if (guard.placements.get(session) === pin.target) role = 'placement';
      }
      obs.failure = { stage, role, reason };
      obs.failureChecks = checks(guard, obs, m, [pin]);
    } catch {}
  }
  function stop(guard, m, site) {
    try {
      const obs = observers.get(guard);
      if (!obs || obs.command !== m || guard.finished.has(m) || obs.ticket.refusal) return;
      const caller = m.sessionId,
        owner = guard.sessions.get(caller)?.targetId;
      const branch = guard.aggregateBranches.get(owner),
        publicChild = obs.ticket.before.child;
      const flags = (key) => ({ ...obs.seen.get(key) });
      const groups = [],
        edges = [];
      let truncated = false;
      for (const group of branch ?? []) {
        if (groups.length === 8) {
          truncated = true;
          break;
        }
        groups.push({ full: group.full === true, hasOwners: !!group.owners.size });
        for (const e of group.edges.values()) {
          if (edges.length === 8) {
            truncated = true;
            break;
          }
          edges.push(describeEdge(guard, obs, e, caller, publicChild, groups.length, flags));
        }
      }
      obs.ticket.refusal = {
        site,
        at: Date.now(),
        ...(obs.failure &&
          !obs.ticket.dispatched &&
          site.startsWith('forward@') && {
            admissionFailure: obs.failure,
            admissionChecks: obs.failureChecks,
          }),
        commandChecks: flags(m),
        observedChildChecks: flags(guard.sessions.get(publicChild?.session)),
        tainted: guard.aggregateTaint.has(m),
        plan: !!guard.privateCompositeReads.get(m),
        privateReader: typeof guard.privateFrames === 'function',
        groups,
        edges,
        truncated,
      };
    } catch {}
  }
  function newTaint(guard, m) {
    try {
      const obs = observers.get(guard);
      return !!obs && obs.command === m && !obs.ticket.taint && !guard.aggregateTaint.has(m);
    } catch {
      return false;
    }
  }
  return { bind, claim, sent, replied, bump, stop, newTaint, taint, terminal, sample };
}

const proofReturns = [
  ['!current()', 'entry', 'not-current'],
  ["!current() || child?.type !== 'iframe' ||", 'child-metadata'],
  ["!current() || parent?.type !== 'page' ||", 'parent-metadata'],
  ['!sessions', 'child-session-set'],
  ['!current() || enabled.error ||', 'child-enable'],
  ['(checking && !this.sameCompositeTree(pin, session, reply)) ||', 'child-tree'],
  ['pin.picture && reply.result.frameTree.childFrames?.length', 'child-tree', 'additional-frames'],
];

function terminalReturn(name, node, source, insert) {
  if (name !== 'proveSharedDocument' && name !== 'provePrivateComposite') return;
  const value = node.consequent.argument;
  if (node.consequent.type !== 'ReturnStatement' || value?.value !== false) return;
  const test = source.slice(node.test.start, node.test.end).replace(/\s+/g, ' ');
  const match =
    name === 'proveSharedDocument'
      ? proofReturns.find(([key]) => (key.endsWith('||') ? test.startsWith(key) : test === key))
      : test === '!(await this.proveSharedDocument(message, pin, deadline))' && [
          test,
          'shared-document',
        ];
  if (!match) return;
  const [, stage, reason = 'unmeasured'] = match;
  const session = stage === 'child-enable' || stage === 'child-tree' ? ',session' : '';
  insert(value.start, `(stockMeter.terminal(this,message,pin,"${stage}","${reason}"${session}),`);
  insert(value.end, ')');
}

const subjects = {
  publishedChildProof: 'entry',
  placeAggregate: 'edge',
  currentAggregate: 'edge',
  aggregateParentCurrent: 'edge',
  privateEdgePin: 'edge',
  privateEdgeCurrent: 'edge',
  privateScopeCurrent: 'scope',
  privateTreeMatches: 'edge',
  provePrivateEdge: 'edge',
  privateCompositePlan: 'message',
  provePrivateComposite: 'message',
  beginComposite: 'message',
  aggregateDenied: 'message',
  sendOwned: 'message',
  check: 'message',
  reaching: 'message',
  onlyPrivatePlacement: 'this.scopes.get(target)',
  privateCompositeReady: 'edge',
  checkPendingComposite: 'message',
  pendingReplyDenied: 'message',
  pendingChildRefresh: 'message',
  sharedDocumentCurrent: 'pin',
  sharedMembersCurrent: 'pin',
  sharedParentRevision: 'pin',
  matchingChildEvidence: 'pin',
  proveSharedDocument: 'pin',
  confirmPictureOwner: 'pin',
  pictureCurrent: 'picture',
  pictureVersionCurrent: 'picture',
  singlePictureOwner: 'snapshot',
  notePicturePageCommit: 'frame',
};

export function beforeEvidence(report, failed) {
  if (!report) return report;
  const { guardInbound, taint, refusal, ...kept } = report;
  if (failed)
    return {
      ...report,
      guardInboundAfterDispatchMs:
        guardInbound && report.dispatchAt !== null ? guardInbound.at - report.dispatchAt : null,
    };
  const { checks, ...plainTaint } = taint ?? {};
  const { admissionChecks, ...plainRefusal } = refusal ?? {};
  return { ...kept, taint: taint && plainTaint, refusal: refusal && plainRefusal };
}

export function observedPlacement(source) {
  const require = createRequire(import.meta.resolve('monocart-coverage-reports'));
  const ast = require('acorn').parse(source, {
    ecmaVersion: 'latest',
    sourceType: 'module',
    locations: true,
  });
  const { simple } = require('acorn-walk');
  const guard = ast.body.find((n) => n.type === 'ClassDeclaration' && n.id?.name === 'Guard');
  const insertions = new Map();
  function insert(at, text, before = false) {
    const parts = insertions.get(at) ?? [];
    if (before) parts.unshift(text);
    else parts.push(text);
    insertions.set(at, parts);
  }
  const entry = {
    constructor: 'bind(this,caller)',
    recordCommand: 'claim(this,message)',
    recordDispatch: 'sent(this,message)',
    receivedEvidence: 'replied(this,was,message)',
  };
  for (const method of guard.body.body) {
    if (method.type !== 'MethodDefinition') continue;
    const name = method.key.name,
      subject = Object.hasOwn(subjects, name) && subjects[name],
      body = method.value.body;
    if (name === 'placeAggregate')
      insert(
        body.start + 1,
        'stockMeter.sample(this,edge,"issuedTreeLoader","observed",witness?.root?.loaderId);stockMeter.sample(this,edge,"guardianTreeLoader","observed",witness?.childGuardian?.root?.loaderId);'
      );
    if (Object.hasOwn(entry, name)) insert(body.start + 1, 'stockMeter.' + entry[name] + ';');
    const site = (node) => node.loc.start.line + ':' + node.loc.start.column;
    const measured = new Set();
    function condition(n) {
      if (!subject || !n || measured.has(n)) return;
      measured.add(n);
      if (n.type === 'UnaryExpression' && n.operator === '!') {
        condition(n.argument);
      } else if (n.type === 'ConditionalExpression') {
        condition(n.consequent);
        condition(n.alternate);
      } else if (n.type === 'LogicalExpression' && n.operator !== '??') {
        condition(n.left);
        condition(n.right);
      } else {
        insert(
          n.start,
          'stockMeter.sample(this,' + subject + ',"' + name + '","' + site(n) + '",(',
          true
        );
        insert(n.end, '))');
      }
    }
    simple(body, {
      UpdateExpression(n) {
        const a = n.argument;
        if (a.type !== 'MemberExpression' || a.object.type !== 'ThisExpression') return;
        if (a.property.name !== 'documentVersion' || a.computed) return;
        insert(n.start, 'stockMeter.bump(this,"' + name + '@' + site(n) + '",(', true);
        insert(n.end, name === 'destroyed' ? '),targetId)' : '))');
      },
      IfStatement(n) {
        terminalReturn(name, n, source, insert);
        condition(n.test);
      },
      ReturnStatement(n) {
        if (n.argument?.type === 'LogicalExpression') condition(n.argument);
        if (
          n.argument?.callee?.name === 'Boolean' &&
          n.argument.arguments[0]?.type === 'LogicalExpression'
        )
          condition(n.argument.arguments[0]);
      },
      ArrowFunctionExpression(n) {
        if (n.body.type === 'LogicalExpression') condition(n.body);
      },
      CallExpression(n) {
        const c = n.callee,
          arg = n.arguments[0];
        if (
          c.object?.object?.type === 'ThisExpression' &&
          c.object.property?.name === 'aggregateTaint' &&
          c.property?.name === 'add' &&
          arg?.type === 'Identifier' &&
          ['stopCasts', 'checkPendingComposite'].includes(name)
        ) {
          insert(n.start, 'stockMeter.taint(stockMeter.newTaint(this,' + arg.name + '),');
          insert(n.end, ',this,' + arg.name + ',"' + name + '@' + site(n) + '")');
        }
        if (
          c.object?.type !== 'ThisExpression' ||
          c.property?.name !== 'refuse' ||
          arg?.type !== 'Identifier'
        )
          return;
        insert(n.start, '(stockMeter.stop(this,' + arg.name + ',"' + name + '@' + site(n) + '"),');
        insert(n.end, ')');
      },
    });
  }
  for (const [at, parts] of [...insertions].sort(([a], [b]) => b - a))
    source = source.slice(0, at) + parts.join('') + source.slice(at);
  return (
    source +
    '\nconst stockMeter = (' +
    placementMeter.toString() +
    ')(globalThis.stockPlacementTickets,' +
    placementCauses.toString() +
    ',' +
    edgeFlags.toString() +
    ');\n'
  );
}
