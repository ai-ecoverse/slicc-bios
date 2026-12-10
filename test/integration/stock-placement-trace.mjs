import { createRequire } from 'node:module';

function placementCauses(guard, pin, causes) {
  const { target, owner, commit, observed } = pin;
  const scope = guard.scopes.get(target),
    next = guard.proofCommits.get(target);
  const root = scope?.placementDocument;
  if (
    guard.retiredTargets.has(target) ||
    guard.retiredTargets.has(owner) ||
    pin.nav.retired ||
    pin.guardian.retired ||
    [...pin.members.keys()].some(
      (e) => e.retired || guard.gone.has(e.session) || guard.detachedSessions.has(e.session)
    )
  )
    causes.add('retired-or-detached');
  if (
    guard.targets.get(target)?.guarded ||
    scope?.knownProtectedOwner ||
    scope?.privateProtected ||
    guard.ownOrigins.get(commit.id)?.positive ||
    guard.workerOrigins.has(target)
  )
    causes.add('protected');
  if (
    [
      next?.loader,
      scope?.loader,
      scope?.bindingLoaders?.get(commit.id),
      root?.loader,
      guard.frameLoaders.get(commit.id),
    ].some((v) => v && v !== commit.loader)
  )
    causes.add('loader-changed');
  if (!next?.loader || !scope?.loader || !root?.loader || !scope.bindingLoaders?.get(commit.id))
    causes.add('loader-absent');
  if ((root?.url && root.url !== commit.url) || (root?.origin && root.origin !== observed.origin))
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
        observers.set(guard, { ticket, seen: new WeakMap(), ordinals: new WeakMap(), next: 0 });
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
  function taint(guard, m, site, action = 'taint-set') {
    try {
      const obs = observers.get(guard);
      if (!obs || obs.command !== m || obs.ticket.taint) return;
      const at = Date.now(),
        causes = new Set();
      const pending = guard.pendingCompositeReplies?.get(m);
      const documents =
        pending?.documents ?? guard.privateCompositeReads.get(m)?.documents?.values();
      for (const pin of documents ?? []) causesFor(guard, pin, causes);
      if (site.startsWith('checkPendingComposite@')) causes.add('recheck-unconfirmed');
      obs.ticket.taint = {
        at,
        site,
        action,
        causes: causes.size ? [...causes] : ['other-or-unmeasured'],
      };
    } catch {}
  }
  function stop(guard, m, site) {
    try {
      const obs = observers.get(guard);
      if (!obs || obs.command !== m || guard.finished.has(m) || obs.ticket.refusal) return;
      if (!obs.ticket.taint && site.startsWith('stopCasts@'))
        taint(guard, m, site, 'refusal-without-recorded-taint');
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
  return { bind, claim, sent, stop, taint, sample };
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
};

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
      IfStatement(n) {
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
          insert(
            n.start,
            '(stockMeter.taint(this,' + arg.name + ',"' + name + '@' + site(n) + '"),'
          );
          insert(n.end, ')');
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
