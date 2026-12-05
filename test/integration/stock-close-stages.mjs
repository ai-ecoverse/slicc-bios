export function stockCloseStages() {
  const roles = ['page', 'popup', 'late'];
  const opens = new Set(),
    samples = new Set();
  let overflow = false;
  function channel(native, enabled = true) {
    const rows = new Map(),
      upper = new Map(),
      lower = new Map(),
      creates = new Set(),
      owned = new Set(),
      ended = new Set(),
      sessions = new Map();
    let available = true,
      exact = native && opens.size === 0,
      sockets = 0,
      closed = false;
    function safe(work) {
      if (!available) return;
      try {
        return work();
      } catch {
        available = false;
      }
    }
    function install(target, role, id) {
      if (
        !Number.isSafeInteger(id) ||
        typeof target !== 'string' ||
        !target ||
        !roles.includes(role) ||
        rows.has(role) ||
        upper.has(id)
      ) {
        available = false;
        return;
      }
      const r = {
        target,
        owned: owned.has(target) && !ended.has(target),
        publicReply: 'pending',
        forward: 'unmeasured',
        backendReply: 'unmeasured',
        retirementOrder: 'unmeasured',
        privateDetach: 'unmeasured',
      };
      rows.set(role, r);
      upper.set(id, r);
    }
    function reply(m, detach = false) {
      if ('error' in m)
        return !('result' in m) &&
          Number.isInteger(m.error?.code) &&
          typeof m.error.message === 'string'
          ? 'error'
          : 'other';
      if (!m.result || typeof m.result !== 'object' || Array.isArray(m.result)) return 'other';
      if (detach) return Object.keys(m.result).length === 0 ? 'ack' : 'other';
      return m.result.success === true ? 'success' : 'other';
    }
    function observePublic(m, out, role) {
      if (m.sessionId !== undefined) return;
      if (out && upper.has(m.id)) {
        available = false;
        return;
      }
      if (out && m.method === 'Target.createTarget') creates.add(m.id);
      else if (!out && creates.delete(m.id) && !m.error && typeof m.result?.targetId === 'string')
        owned.add(m.result.targetId);
      else if (out && m.method === 'Target.closeTarget' && roles.includes(role))
        install(m.params?.targetId, role, m.id);
      else if (!out && m.method === 'Target.targetDestroyed') ended.add(m.params?.targetId);
      else if (
        !out &&
        m.method === 'Target.targetCreated' &&
        ended.has(m.params?.targetInfo?.targetId)
      )
        exact = false;
      else if (!out && !m.method && upper.has(m.id)) {
        const row = upper.get(m.id);
        if (row.publicReply !== 'pending') available = false;
        else row.publicReply = reply(m);
      }
    }
    function backend(m, out) {
      if (m.sessionId !== undefined || !exact) return;
      const p = m.params ?? {};
      if (out && lower.has(m.id)) {
        exact = false;
        return;
      }
      if (out && m.method === 'Target.closeTarget') {
        const r = upper.get(m.id);
        if (r?.owned && r.target === p.targetId && r.forward === 'unmeasured') {
          r.forward = 'observed';
          r.backendReply = 'pending';
          lower.set(m.id, { close: r });
        }
      } else if (
        out &&
        m.method === 'Target.attachToTarget' &&
        Number.isSafeInteger(m.id) &&
        m.id >= 2 ** 30
      ) {
        lower.set(m.id, { attach: p.targetId });
      } else if (
        out &&
        m.method === 'Target.detachFromTarget' &&
        Number.isSafeInteger(m.id) &&
        m.id >= 2 ** 30
      ) {
        const target = sessions.get(p.sessionId),
          found = [...rows.values()].filter(
            (r) => target && r.owned && r.target === target && r.forward === 'observed'
          );
        if (found.length === 1) {
          if (found[0].privateDetach !== 'unmeasured') {
            exact = false;
            return;
          }
          found[0].privateDetach = 'pending';
          lower.set(m.id, { detach: found[0] });
        }
      } else if (!out && m.method === 'Target.targetDestroyed') {
        ended.add(p.targetId);
        for (const r of rows.values())
          if (
            r.target === p.targetId &&
            r.forward === 'observed' &&
            r.retirementOrder === 'unmeasured'
          )
            r.retirementOrder = r.backendReply === 'pending' ? 'destroyFirst' : 'replyFirst';
      } else if (!out && m.method === 'Target.targetCreated' && ended.has(p.targetInfo?.targetId))
        exact = false;
      else if (!out && !m.method) {
        const ticket = lower.get(m.id);
        lower.delete(m.id);
        if (ticket?.close) ticket.close.backendReply = reply(m);
        if (ticket?.attach && !m.error && typeof m.result?.sessionId === 'string') {
          if (sessions.has(m.result.sessionId)) exact = false;
          else sessions.set(m.result.sessionId, ticket.attach);
        }
        if (ticket?.detach) ticket.detach.privateDetach = reply(m, true);
      }
    }
    function observe(m, out, raw, role) {
      safe(() => {
        if (raw) backend(m, out);
        else observePublic(m, out, role);
        if (creates.size + owned.size + ended.size + sessions.size + lower.size > 512)
          available = false;
      });
    }
    const ch = {
      observe,
      publicText: (text, out, role) => safe(() => observe(JSON.parse(text), out, false, role)),
      end: () => {
        if (!closed)
          for (const r of rows.values())
            r.atEnd = r.publicReply === 'pending' ? 'endBeforePublicReply' : 'replyBeforeEnd';
        closed = true;
      },
      ambiguous: () => {
        exact = false;
      },
      socket: () => {
        if (++sockets !== 1) exact = false;
        return enabled && native ? (m, out) => observe(m, out, true) : undefined;
      },
      report: () =>
        available
          ? [...rows].map(([role, r]) => ({
              role,
              publicReply: r.publicReply,
              forward: exact ? r.forward : 'unmeasured',
              backendReply: exact ? r.backendReply : 'unmeasured',
              retirementOrder: exact ? r.retirementOrder : 'unmeasured',
              privateDetach: exact ? r.privateDetach : 'unmeasured',
              transportOrder: r.atEnd ?? 'unmeasured',
            }))
          : [],
    };
    for (const other of opens) other.ambiguous();
    opens.add(ch);
    if (enabled && samples.size < 8) samples.add(ch);
    else if (enabled) overflow = true;
    return ch;
  }
  return {
    open: channel,
    opened: (ch) => opens.delete(ch),
    socket: () => (opens.size === 1 ? [...opens][0].socket() : undefined),
    report: () => (overflow ? [] : [...samples].flatMap((ch) => ch.report())),
  };
}

export function observeClose(work) {
  try {
    return work();
  } catch {
    return undefined;
  }
}

export function closeSummary(steps, samples) {
  const allowed = {
    publicReply: ['pending', 'success', 'error', 'other'],
    forward: ['observed'],
    backendReply: ['pending', 'success', 'error', 'other'],
    retirementOrder: ['destroyFirst', 'replyFirst'],
    privateDetach: ['pending', 'ack', 'error', 'other'],
    transportOrder: ['endBeforePublicReply', 'replyBeforeEnd'],
  };
  return steps
    .filter((s) => ['page', 'popup', 'late'].includes(s.role))
    .map(({ role, complete }) => {
      const hits = Array.isArray(samples) ? samples.filter((s) => s?.role === role) : [];
      const one = hits.length === 1 ? hits[0] : {};
      return {
        role,
        call: complete === true ? 'returned' : 'didNotReturn',
        ...Object.fromEntries(
          Object.entries(allowed).map(([k, values]) => [
            k,
            values.includes(one[k]) ? one[k] : 'unmeasured',
          ])
        ),
      };
    });
}
