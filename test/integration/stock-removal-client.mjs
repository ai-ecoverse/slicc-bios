import { createHash } from 'node:crypto';

const digest = (b) => createHash('sha256').update(b).digest('hex');
const png = (b) =>
  b.length > 100 && b.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
export function removalTraffic(url) {
  let actor,
    parent,
    nav,
    commit,
    doc,
    phase,
    child,
    ambiguous = false,
    changed = false,
    done = false,
    postGap = false,
    otherPost = false,
    returnedPostPng;
  const shots = {};
  function packet(id, m, out) {
    if (done) return;
    if (out && m.method === 'Page.navigate' && m.params?.url === url) {
      if (nav !== undefined || !m.sessionId || !Number.isSafeInteger(m.id)) {
        changed = true;
        return;
      }
      actor = id;
      parent = m.sessionId;
      nav = m.id;
      return;
    }
    if (
      out &&
      phase === 'after' &&
      m.method === 'Page.captureScreenshot' &&
      (id !== actor || m.sessionId !== parent)
    )
      otherPost = true;
    if (id !== actor || !parent) return;
    const p = m.params ?? {};
    if (
      !out &&
      ((m.method === 'Target.detachedFromTarget' && p.sessionId === parent) ||
        (m.sessionId === parent &&
          ['Page.documentOpened', 'Inspector.detached', 'Inspector.targetCrashed'].includes(
            m.method
          )))
    )
      changed = true;
    if (m.sessionId !== parent) return;
    if (!out && m.id === nav && !m.method) {
      if (doc || m.error) changed = true;
      doc = { frame: m.result?.frameId, loader: m.result?.loaderId };
    }
    if (!out && m.method === 'Page.frameNavigated' && !p.frame?.parentId) {
      if (
        commit &&
        (p.frame?.url !== url ||
          p.frame?.id !== commit.frame ||
          p.frame?.loaderId !== commit.loader ||
          p.type === 'BackForwardCacheRestore')
      )
        changed = true;
      if (p.frame?.url === url) commit = { frame: p.frame.id, loader: p.frame.loaderId };
    }
    if (!out && m.method === 'Target.attachedToTarget' && p.targetInfo?.type === 'iframe') {
      if (child) ambiguous = true;
      else
        child = {
          session: p.sessionId,
          target: p.targetInfo.targetId,
          parentFrame: p.targetInfo.parentFrameId,
        };
    }
    const prev = Object.values(shots).find((s) => s.id === m.id);
    if (prev && out) {
      prev.duplicate = true;
      return;
    }
    if (out && phase && m.method === 'Page.captureScreenshot') {
      if (shots[phase]) {
        shots[phase].duplicate = true;
        return;
      }
      if (!Number.isSafeInteger(m.id)) {
        changed = true;
        return;
      }
      shots[phase] = { id: m.id };
      return phase;
    }
    if (!out && !m.method && prev) {
      if (prev.reply) prev.duplicate = true;
      const reason = m.error?.message;
      const standard =
        !('result' in m) &&
        Number.isInteger(m.error?.code) &&
        typeof reason === 'string' &&
        reason.startsWith('slicc: refused:');
      if (standard && reason.length <= 1024)
        prev.refusal = { length: reason.length, digest: digest(reason) };
      prev.reply = m.error
        ? standard
          ? 'standard refusal'
          : 'other error'
        : typeof m.result?.data === 'string'
          ? 'data'
          : 'other';
      if (prev.reply === 'data') {
        const b = Buffer.from(m.result.data, 'base64');
        if (png(b)) prev.digest = digest(b);
      }
    }
  }
  return {
    packet,
    begin(which) {
      phase = which;
    },
    lost(id) {
      if (!done && id === actor && !shots.after?.reply) postGap = true;
    },
    match(which, data) {
      const s = shots[which],
        b = Buffer.from(data);
      phase = undefined;
      const valid = png(b);
      if (which === 'after') returnedPostPng = valid;
      if (!s) return false;
      s.match = !s.duplicate && valid && s.digest === digest(b);
      delete s.digest;
      return s.match;
    },
    failed(which, error) {
      const s = shots[which];
      if (s) {
        const message = typeof error?.message === 'string' ? error.message : '';
        const at = message.indexOf('slicc: refused:');
        const end = at + (s.refusal?.length ?? 0);
        s.refused =
          s.reply === 'standard refusal' &&
          !s.duplicate &&
          !!s.refusal &&
          at >= 0 &&
          (end === message.length || message[end] === '\n' || message[end] === '\r') &&
          digest(message.slice(at, end)) === s.refusal.digest;
        delete s.refusal;
      }
      phase = undefined;
    },
    end() {
      done = true;
    },
    summary() {
      const shot = (which) => {
        const s = shots[which];
        return (
          s && {
            id: s.id,
            reply: s.reply,
            refused: s.refused === true,
            match: !!s.match && !s.duplicate,
            duplicate: !!s.duplicate,
          }
        );
      };
      return {
        actor,
        parent,
        nav,
        frame: doc?.frame,
        loader: doc?.loader,
        changed,
        confirmed:
          !changed &&
          !!doc?.frame &&
          !!doc.loader &&
          doc.frame === commit?.frame &&
          doc.loader === commit.loader,
        child: !ambiguous && child?.parentFrame === doc?.frame ? child : undefined,
        ambiguous,
        postGap,
        otherPost,
        returnedPostPng,
        before: shot('before'),
        after: shot('after'),
      };
    },
  };
}

export function removalResult(workflow, pub, raw) {
  const post = pub?.after;
  const joined =
    !!post &&
    !post.duplicate &&
    pub.confirmed &&
    raw?.complete === true &&
    typeof raw.competing === 'boolean' &&
    Array.isArray(raw.notices) &&
    Number.isSafeInteger(raw.actor) &&
    raw.actor === pub.actor &&
    raw.navigation === pub.nav &&
    raw.parent === pub.parent &&
    raw.frame === pub.frame &&
    raw.loader === pub.loader &&
    raw.id === post.id &&
    raw.reply === post.reply;
  const edge =
    joined &&
    pub.child?.session &&
    raw.child?.session === pub.child.session &&
    raw.child.target === pub.child.target;
  const r = edge && !raw.competing && raw.capture;
  const capture =
    r &&
    ((r.calls === 1 &&
      ((r.reply === 'data' && (post.match || post.refused)) ||
        (r.reply === 'error' && post.refused))) ||
      (r.calls === 0 && r.reply === 'not forwarded' && post.refused))
      ? r
      : null;
  return {
    workflow,
    publicParentDocument: pub?.confirmed ?? false,
    publicPostRequest: !!post,
    publicPostReply: post?.reply ?? 'unmeasured',
    publicImageMatches: post?.match ?? false,
    postNativeCalls: capture ? capture.calls : null,
    postNativeReply: capture ? capture.reply : 'unmeasured',
    competingEntries: joined ? !!(pub.ambiguous || raw.competing) : null,
    firstNoticesThroughPublicReply: joined ? raw.notices : null,
    lossDuringPost: joined ? raw.lossDuringPost : null,
    parentGuardianRemove:
      edge && !raw.competing && raw.guardian
        ? raw.notices.includes('parent guardian remove')
          ? 'observed'
          : 'not observed through matched reply'
        : 'unmeasured',
    emptyAtAcquisition: edge ? raw.empty : null,
    priorPlacementInputs:
      edge && !raw.competing && pub.before?.match && pub.before?.id === raw.before
        ? raw.inputs
        : null,
    internalRequiredPlacedRetired: 'unmeasured',
  };
}
