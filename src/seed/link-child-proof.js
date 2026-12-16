import { linkWitness } from './link-placement.js';

function noFrameOwner(root, url) {
  if (
    root?.nodeName !== '#document' ||
    root.documentURL !== url ||
    !Array.isArray(root.children) ||
    !root.children.length
  )
    return false;
  const pending = [root];
  for (let n = 0; pending.length; n++) {
    const node = pending.pop();
    if (
      n >= 16384 ||
      !node ||
      typeof node.nodeName !== 'string' ||
      !node.nodeName ||
      ['FRAME', 'IFRAME', 'OBJECT', 'EMBED', 'PORTAL', 'FENCEDFRAME'].includes(
        node.nodeName.toUpperCase()
      ) ||
      node.frameId ||
      node.contentDocument ||
      node.importedDocument
    )
      return false;
    if (node.childNodeCount !== undefined && node.childNodeCount !== (node.children?.length ?? 0))
      return false;
    for (const field of ['children', 'shadowRoots', 'pseudoElements']) {
      const children = node[field];
      if (children === undefined) continue;
      if (!Array.isArray(children) || n + pending.length + children.length >= 16384) return false;
      for (const child of children) pending.push(child);
    }
    if (node.templateContent) pending.push(node.templateContent);
  }
  return true;
}

function currentProof(guard, wire, proof) {
  const { record, revision, turn, epoch } = proof;
  const {
    targetId,
    entry,
    nav,
    message: { sessionId },
    child,
  } = record;
  return (
    wire.epoch() === epoch &&
    guard.subscriptionProof.get(targetId) === record &&
    record.epoch === guard.proofEpoch.get(targetId) &&
    guard.revisions.get(targetId) === revision &&
    entry.contextTurn === turn &&
    entry.published &&
    guard.publishing(sessionId, targetId, entry) &&
    guard.shown.has(sessionId) &&
    !guard.quarantined.has(sessionId) &&
    !guard.retiredTargets.has(targetId) &&
    guard.navs.get(targetId) === nav &&
    guard.navSessions.get(nav.session) === nav &&
    !guard.gone.has(nav.session) &&
    !guard.blocked.has(nav.session) &&
    guard.strandable(targetId, nav) &&
    !guard.closed &&
    !guard.closing &&
    !nav.retired &&
    !nav.scrub &&
    !guard.opening.has(nav.session) &&
    !guard.targets.get(targetId)?.guarded &&
    !guard.placementsPending.has(targetId) &&
    !guard.locked(sessionId) &&
    !guard.scopes.get(targetId)?.protectedOwner &&
    !guard.rootSealed(sessionId) &&
    !guard.errorRecord(targetId) &&
    !guard.pendingTarget(targetId) &&
    guard.scopes.get(targetId)?.loader === child.loader &&
    guard.frameRoots.get(targetId) === child.root &&
    guard.frames.get(child.root) === child.url &&
    guard.targets.get(targetId)?.url === child.url &&
    [...(guard.contextChecks.get(sessionId)?.values() ?? [])].every(
      (item) => item.done || item === record
    ) &&
    ![...guard.failedProof.keys()].some((id) => guard.relatedProof(targetId, id)) &&
    ![...guard.subscriptionProof].some(
      ([id, cause]) => cause !== record && guard.relatedProof(targetId, id)
    )
  );
}

export function nativeSubscriptions(guard) {
  const wire = guard.route === 'link' && linkWitness(guard.connection);
  if (!wire) return;
  const receipts = new WeakMap();
  const proved = new WeakMap();
  const current = (proof) => currentProof(guard, wire, proof);
  async function read(proof, method, params, session, after) {
    const answer = await guard.call(method, params, session, Date.now() + 1000, undefined, {
      observe: false,
    });
    const receipt = receipts.get(answer);
    if (answer.error || answer.sessionId !== session || !receipt || receipt.unmodified === false)
      proof.refused = true;
    return !answer.error &&
      answer.sessionId === session &&
      current(proof) &&
      wire.current(receipt, after)
      ? { result: answer.result, receipt }
      : undefined;
  }
  async function tree(proof, after) {
    const { nav, child } = proof.record;
    const { loader } = child;
    const answer = await read(proof, 'Page.getFrameTree', {}, nav.session, after);
    const frames = guard.documentFrames(answer?.result?.frameTree);
    const root = frames?.[0];
    return (
      frames?.length === 1 &&
      !root.parentId &&
      root.id === child.root &&
      typeof loader === 'string' &&
      loader &&
      root.loaderId === loader &&
      root.url === child.url &&
      /^https?:/.test(root.url) &&
      URL.parse(root.url)?.origin === root.securityOrigin &&
      !root.unreachableUrl &&
      !guard.protectedFrame(root) &&
      !guard.errorFrames.has(root.id) &&
      answer.receipt
    );
  }
  async function open(proof) {
    const {
      record: { targetId, nav, child },
    } = proof;
    const target = await read(proof, 'Target.getTargetInfo', { targetId });
    const info = target?.result?.targetInfo;
    if (
      !info ||
      info.targetId !== targetId ||
      info.type !== 'page' ||
      info.url !== child.url ||
      info.parentId ||
      info.openerId ||
      !guard.sameAttachedTargetInfo(info, guard.targets.get(targetId)?.info) ||
      guard.hinted(info) ||
      guard.errorRecord(targetId) ||
      guard.pendingTarget(targetId)
    )
      return;
    const placed = await tree(proof, target.receipt);
    if (!placed) return;
    let owners;
    try {
      owners = await read(
        proof,
        'DOM.getDocument',
        { depth: -1, pierce: true },
        nav.session,
        placed
      );
    } finally {
      if (
        guard.navSessions.get(nav.session) === nav &&
        !guard.gone.has(nav.session) &&
        !guard.closed &&
        !guard.closing
      ) {
        const disabled = await guard.call('DOM.disable', {}, nav.session, Date.now() + 1000);
        if (disabled.error) owners = undefined;
      }
    }
    if (!current(proof) || !noFrameOwner(owners?.result?.root, child.url)) return;
    const opening = await tree(proof, owners.receipt);
    if (opening && current(proof)) proof.opened = opening;
  }
  async function attempt(proof) {
    try {
      await open(proof);
      const next = wire.epoch();
      if (!proof.opened && !proof.refused && next && next !== proof.epoch) {
        proof.epoch = next;
        if (current(proof)) await open(proof);
      }
    } catch {}
  }
  return {
    child(record) {
      const { entry, nav, targetId, message } = record;
      const {
        sessionId,
        params: { context },
      } = message;
      const frame = context.auxData.frameId;
      const root = guard.frameRoots.get(targetId);
      const scope = guard.scopes.get(targetId);
      const loader = nav?.contextCommit?.loader ?? scope?.loader;
      if (
        entry &&
        nav &&
        loader &&
        root &&
        frame !== root &&
        typeof context.uniqueId === 'string' &&
        context.uniqueId &&
        guard.contextOwners.get(message)?.entry === entry &&
        scope?.treeFrames?.has(frame) &&
        !scope.knownProtectedOwner &&
        !guard.failedScope(sessionId) &&
        !guard.locked(sessionId) &&
        !guard.is.contextOrigin(context.origin) &&
        !guard.is.url(guard.frames.get(frame)) &&
        !guard.errorFrames.has(frame) &&
        !guard.contentErrors.has(frame)
      )
        record.child = { root, loader, url: guard.targets.get(targetId)?.url };
    },
    receive(message, receipt) {
      if (message.id !== undefined || wire.current(receipt)) receipts.set(message, receipt);
    },
    retired(record) {
      const proof = {
        record,
        revision: guard.revisions.get(record.targetId),
        turn: record.entry.contextTurn,
        epoch: wire.epoch(),
      };
      if (!proof.epoch || !current(proof)) return;
      proved.set(record, proof);
      void attempt(proof);
    },
    arrival(message, entry) {
      const proof = proved.get(guard.subscriptionProof.get(entry.targetId));
      const event = receipts.get(message);
      return proof?.opened &&
        entry === proof.record.entry &&
        message.params?.frameId === proof.record.child.root &&
        current(proof) &&
        wire.current(event, proof.opened)
        ? { proof, event }
        : undefined;
    },
    async confirm({ proof, event }) {
      return current(proof) && wire.current(event, proof.opened) && (await tree(proof, event));
    },
    admits({ proof, event }, end) {
      return current(proof) && wire.current(event, proof.opened) && wire.current(end, event);
    },
  };
}
