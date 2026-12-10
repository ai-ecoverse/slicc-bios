export function removalWire(url, inner) {
  const sessions = new Map(),
    tickets = new Map(),
    shots = new Map(),
    notices = [];
  const key = (m) => JSON.stringify([m.sessionId ?? null, m.id]);
  const id = (s) => typeof s === 'string' && s.length > 0;
  const ok = (m) =>
    !m.error && m.result && typeof m.result === 'object' && !Array.isArray(m.result);
  let actor,
    opening = false,
    sockets = 0,
    exact = true,
    closed = false,
    parent,
    navigation,
    doc,
    answer,
    child,
    competing = false,
    guardian,
    beforeInputs,
    active,
    post,
    completed;
  const role = (sid) => sessions.get(sid);
  const live = (e) => e && !e.dead && role(e.sid) === e;
  const privatePage = (e, target) =>
    live(e) &&
    e.target === target &&
    !e.outer &&
    !e.publicAttach &&
    !e.disabled &&
    e.private &&
    e.page &&
    e.fetch;
  const anchored = () =>
    live(parent) && doc && doc.frame === answer?.frame && doc.loader === answer.loader;
  function note(kind) {
    if (!notices.includes(kind)) notices.push(kind);
    if (post && !completed) post.lost = true;
  }
  function generation() {
    if (child) {
      child.gen++;
      child.info = false;
      child.issued = undefined;
      child.independent = undefined;
    }
  }
  function overlap() {
    competing = true;
    generation();
    note('competing entry');
  }
  function bind(sid, target, source, outer) {
    if (!id(sid) || !id(target)) {
      exact = false;
      return;
    }
    const e = role(sid) ?? { sid, target };
    if (e.dead || e.target !== target || e[source]) {
      exact = false;
      return;
    }
    e[source] = true;
    if (source === 'notice') e.outer = outer;
    sessions.set(sid, e);
    return e;
  }
  function attach(m, p) {
    const i = p.targetInfo,
      e = bind(p.sessionId, i?.targetId, 'notice', m.sessionId);
    if (!e || !parent || i.type !== 'iframe') return;
    if (child && e.target === child.entry.target && e !== child.entry && m.sessionId) overlap();
    if (m.sessionId !== parent.sid) return;
    if (child) {
      overlap();
      return;
    }
    child = {
      entry: e,
      doc,
      gen: 0,
      parentFrame: i.parentFrameId,
      parentTarget: i.parentId,
      empty: i.url === '',
    };
    if (
      [...sessions.values()].some(
        (other) => other !== e && other.target === e.target && (other.outer || other.publicAttach)
      ) ||
      [...tickets.values()].some(
        (t) => t.method === 'Target.attachToTarget' && !t.internal && t.target === e.target
      )
    )
      overlap();
  }
  function proof(m, e) {
    if (
      !child ||
      !anchored() ||
      child.doc !== doc ||
      !live(child.entry) ||
      competing ||
      notices.length ||
      child.parentFrame !== doc.frame ||
      child.parentTarget !== parent.target
    )
      return;
    const target = child.entry.target;
    const kind =
      m.method === 'Target.getTargetInfo'
        ? m.sessionId === undefined && m.params?.targetId === target && 'info'
        : e === child.entry
          ? 'issued'
          : privatePage(e, target) && 'independent';
    if (kind) return { kind, child, gen: child.gen, doc, e };
  }
  function verified(t, m) {
    const p = t.proof;
    if (
      !p ||
      !ok(m) ||
      child !== p.child ||
      p.gen !== child.gen ||
      !anchored() ||
      p.doc !== doc ||
      notices.length ||
      competing ||
      !live(child.entry) ||
      (p.e && !live(p.e))
    )
      return;
    const target = child.entry.target;
    if (p.kind === 'info') {
      const i = m.result.targetInfo;
      child.info =
        i?.targetId === target &&
        i.type === 'iframe' &&
        i.url === inner &&
        i.parentId === parent.target &&
        i.parentFrameId === doc.frame;
    } else {
      const f = m.result.frameTree?.frame;
      if (
        f?.id !== target ||
        f.parentId !== doc.frame ||
        f.url !== inner ||
        !id(f.loaderId) ||
        f.securityOrigin !== new URL(inner).origin ||
        f.unreachableUrl ||
        f.unreachableURL ||
        (child.loader && child.loader !== f.loaderId)
      ) {
        generation();
        note('contradictory child tree');
        return;
      }
      child.loader = f.loaderId;
      if (p.kind === 'independent') {
        if (!privatePage(p.e, target)) return;
        if (child.guard && child.guard !== p.e) {
          overlap();
          return;
        }
        child.guard = p.e;
      }
      child[p.kind] = f.loaderId;
    }
  }
  function event(m) {
    const p = m.params ?? {},
      e = role(m.sessionId),
      f = p.frame;
    if (m.method === 'Target.attachedToTarget') return attach(m, p);
    if (m.method === 'Target.detachedFromTarget') {
      const lost = role(p.sessionId);
      if (lost) lost.dead = true;
      if (parent && lost === parent) {
        note('parent session detach');
        exact = false;
      }
      if (guardian && lost === guardian) {
        note('parent guardian detach');
        exact = false;
      }
      if (child && (lost === child.entry || (child.guard && lost === child.guard))) {
        generation();
        note(lost === child.entry ? 'issued child session detach' : 'child guardian detach');
      }
      return;
    }
    if (!parent) return;
    if (
      (m.method === 'Target.targetDestroyed' || m.method === 'Target.targetCrashed') &&
      p.targetId === parent.target
    )
      exact = false;
    if (
      e?.target === parent.target &&
      (m.method === 'Inspector.detached' ||
        m.method === 'Inspector.targetCrashed' ||
        (m.method === 'Page.documentOpened' && (!f || f.id === doc?.frame)))
    )
      exact = false;
    if (m.method === 'Page.frameNavigated' && !f?.parentId && e?.target === parent.target) {
      if (
        doc &&
        (f?.id !== doc.frame ||
          f?.loaderId !== doc.loader ||
          f?.url !== url ||
          m.params.type === 'BackForwardCacheRestore')
      )
        exact = false;
      if (!doc && e === parent && f?.url === url && id(f.id) && id(f.loaderId))
        doc = { frame: f.id, loader: f.loaderId };
    }
    if (m.method === 'Page.frameDetached' && doc && p.frameId === doc.frame) exact = false;
    if (!child) return;
    const target = child.entry.target;
    if (
      m.method === 'Target.targetCreated' &&
      p.targetInfo?.targetId === target &&
      notices.includes('child target destroyed')
    )
      overlap();
    if (
      m.method === 'Target.targetInfoChanged' &&
      p.targetInfo?.targetId === target &&
      ((p.targetInfo.url && p.targetInfo.url !== inner) ||
        (p.targetInfo.parentId && p.targetInfo.parentId !== parent.target))
    ) {
      generation();
      note('child identity changed');
    }
    if (m.method === 'Target.targetDestroyed' && p.targetId === target) {
      generation();
      note('child target destroyed');
    }
    if (
      (m.method === 'Target.targetCrashed' && p.targetId === target) ||
      (e?.target === target &&
        ['Inspector.detached', 'Inspector.targetCrashed', 'Page.documentOpened'].includes(m.method))
    ) {
      generation();
      note('child lifetime changed');
    }
    if (m.method === 'Page.frameNavigated' && f?.id === target) {
      if (
        !id(f.loaderId) ||
        f.url !== inner ||
        m.params.type === 'BackForwardCacheRestore' ||
        (child.loader && child.loader !== f.loaderId)
      )
        note('child document changed');
      if (child.loader !== f.loaderId || notices.length) {
        generation();
        if (post) post.lost = true;
      }
      child.loader = f.loaderId;
    }
    if (m.method === 'Page.frameDetached' && p.frameId === target) {
      generation();
      if (p.reason !== 'remove') note(p.reason === 'swap' ? 'swap' : 'other frame detach');
      else if (guardian && e === guardian && privatePage(e, parent.target))
        note('parent guardian remove');
      else if (e === parent) note('public parent remove');
      else if (child.guard && e === child.guard) note('child guardian remove');
      else
        note(
          guardian && id(m.sessionId) && m.sessionId !== guardian.sid
            ? 'other recipient remove'
            : 'unattributed remove'
        );
    }
  }
  function packet(m, out) {
    if (sockets !== 1 || closed || !exact) return;
    const k = key(m),
      shot = shots.get(k),
      e = role(m.sessionId),
      p = m.params ?? {};
    const measuring = active;
    if (
      measuring &&
      !shot &&
      !completed &&
      ((out && m.method === 'Page.captureScreenshot') || (!m.method && m.id === measuring.id))
    ) {
      exact = false;
      return;
    }
    if (shot && (out || !m.method)) {
      if (
        completed ||
        shot.publicDone ||
        (out && (m.method !== 'Page.captureScreenshot' || ++shot.calls !== 1)) ||
        (!out && (shot.calls !== 1 || shot.reply))
      ) {
        exact = false;
        return;
      }
      if (!out)
        shot.reply =
          m.error && !m.result && Number.isInteger(m.error.code)
            ? 'error'
            : ok(m) && typeof m.result.data === 'string' && m.result.data.length
              ? 'data'
              : 'other';
      else if (shot.which === 'before') {
        const owners = [...sessions.values()].filter((x) => privatePage(x, parent.target));
        if (owners.length === 1) guardian = owners[0];
        if (
          child &&
          [...sessions.values()].filter((x) => privatePage(x, child.entry.target)).length > 1
        )
          overlap();
        shot.gen = child?.gen;
        beforeInputs =
          !!guardian &&
          !competing &&
          !notices.length &&
          !!child?.info &&
          live(child.entry) &&
          privatePage(child.guard, child.entry.target) &&
          !!child.issued &&
          child.issued === child.independent;
      }
      return;
    }
    if (completed) return;
    if (!out && m.method) return event(m);
    if (!Number.isSafeInteger(m.id)) return;
    if (out) {
      const internal = m.id >= 2 ** 30,
        t = { method: m.method, e, target: p.targetId, internal };
      switch (m.method) {
        case 'Page.navigate':
          if (p.url !== url) {
            if (parent && e === parent) exact = false;
            return;
          }
          if (parent || !live(e)) {
            exact = false;
            return;
          }
          parent = e;
          navigation = m.id;
          break;
        case 'Target.attachToTarget':
          if (m.sessionId !== undefined || p.flatten !== true) return;
          if (child && p.targetId === child.entry.target && !internal) overlap();
          break;
        case 'Page.disable':
        case 'Fetch.disable':
          if (e) {
            e.disabled = true;
            if (e === guardian || (child?.guard && e === child.guard)) {
              generation();
              note('subscription changed');
            }
          }
          return;
        case 'Page.enable':
        case 'Fetch.enable': {
          if (!internal || !e?.private) return;
          if (m.method === 'Fetch.enable') {
            const [pattern, ...rest] = p.patterns ?? [];
            if (
              rest.length ||
              pattern?.urlPattern !== '*' ||
              pattern.resourceType !== 'Document' ||
              pattern.requestStage !== 'Request'
            )
              return;
          }
          break;
        }
        case 'Target.getTargetInfo':
        case 'Page.getFrameTree':
          if (!internal) return;
          t.proof = proof(m, e);
          break;
        default:
          return;
      }
      if (tickets.has(k)) {
        exact = false;
        return;
      }
      tickets.set(k, t);
    } else {
      const t = tickets.get(k);
      if (!t) return;
      if (t.done) {
        exact = false;
        return;
      }
      t.done = true;
      if (!ok(m)) return;
      if (t.method === 'Target.attachToTarget') {
        bind(m.result.sessionId, t.target, t.internal ? 'private' : 'publicAttach');
        if (!t.internal && child?.entry.target === t.target) overlap();
      } else if (t.method === 'Page.navigate')
        answer = { frame: m.result.frameId, loader: m.result.loaderId };
      else if (t.method === 'Page.enable' && live(t.e) && !Object.keys(m.result).length)
        t.e.page = true;
      else if (t.method === 'Fetch.enable' && live(t.e)) t.e.fetch = true;
      else verified(t, m);
      if (
        child &&
        (t.method === 'Page.enable' || t.method === 'Fetch.enable') &&
        privatePage(t.e, child.entry.target) &&
        [...sessions.values()].filter((x) => privatePage(x, child.entry.target)).length > 1
      )
        overlap();
    }
  }
  function safe(work) {
    try {
      work();
      if (sessions.size + tickets.size > 512) exact = false;
    } catch {
      exact = false;
    }
  }
  function mark(id, m, which) {
    if (
      id !== actor ||
      !['before', 'after'].includes(which) ||
      !parent ||
      m.sessionId !== parent.sid ||
      m.method !== 'Page.captureScreenshot' ||
      !Number.isSafeInteger(m.id)
    ) {
      exact = false;
      return;
    }
    const k = key(m);
    if (
      active ||
      shots.has(k) ||
      [...shots.values()].some((x) => x.which === which) ||
      !anchored()
    ) {
      exact = false;
      return;
    }
    const s = { which, id: m.id, calls: 0 };
    active = s;
    shots.set(k, s);
    if (which === 'after') post = s;
  }
  function delivered(id, m) {
    if (id !== actor || m.method || !Number.isSafeInteger(m.id)) return;
    const shot = shots.get(key(m));
    if (!shot) return;
    if (shot.publicDone) {
      exact = false;
      return;
    }
    shot.publicDone = true;
    active = undefined;
    const reply =
      ok(m) && typeof m.result.data === 'string' && m.result.data.length
        ? 'data'
        : m.error &&
            !m.result &&
            Number.isInteger(m.error.code) &&
            /^slicc: refused:/.test(m.error.message)
          ? 'standard refusal'
          : 'other';
    if (shot.which === 'before') {
      if (
        shot.calls !== 1 ||
        shot.reply !== 'data' ||
        reply !== 'data' ||
        shot.gen !== child?.gen ||
        notices.length ||
        !live(guardian)
      )
        beforeInputs = false;
      return;
    }
    completed = {
      complete: true,
      actor,
      navigation,
      parent: parent.sid,
      frame: doc?.frame,
      loader: doc?.loader,
      child: child && { session: child.entry.sid, target: child.entry.target },
      id: shot.id,
      before: [...shots.values()].find((x) => x.which === 'before' && x.publicDone)?.id,
      reply,
      competing,
      notices: [...notices],
      lossDuringPost: shot.lost === true,
      guardian: !!guardian,
      empty: child?.empty,
      inputs: beforeInputs === true,
      capture:
        !closed &&
        anchored() &&
        !competing &&
        !shot.lost &&
        ((shot.calls === 1 &&
          ((shot.reply === 'data' && (reply === 'data' || reply === 'standard refusal')) ||
            (shot.reply === 'error' && reply === 'standard refusal'))) ||
          (shot.calls === 0 && reply === 'standard refusal'))
          ? { calls: shot.calls, reply: shot.reply ?? 'not forwarded' }
          : null,
    };
  }
  return {
    open(id) {
      if (actor !== undefined) {
        if (!completed) exact = false;
        return;
      }
      actor = id;
      opening = true;
    },
    opened() {
      opening = false;
    },
    incomplete() {
      if (!completed) exact = false;
    },
    socket() {
      if (!opening) {
        if (actor !== undefined && !completed) exact = false;
        return;
      }
      if (++sockets !== 1) exact = false;
      return (m, out) => safe(() => packet(m, out));
    },
    mark: (id, m, which) => safe(() => mark(id, m, which)),
    delivered: (id, m) => safe(() => delivered(id, m)),
    end(id) {
      if (actor === id) {
        if (!completed) exact = false;
        closed = true;
      }
    },
    report() {
      return exact && sockets === 1 ? (completed ?? null) : null;
    },
  };
}
