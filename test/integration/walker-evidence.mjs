export function walkerEvidence(destination) {
  const unknown = 'unmeasured';
  const blank = 'data:text/html,%3Ctitle%3Eblocked%3C%2Ftitle%3E';
  const errorPage = 'chrome-error://chromewebdata/';
  const id = (v) => typeof v === 'string' && v.length > 0 && v.length <= 256;
  const privateSessions = new Set();
  const armed = new Set();
  const pending = new Map();
  const fields = {
    guardianPause: unknown,
    failCall: unknown,
    failReply: unknown,
    errorCommit: unknown,
    treeAfterError: unknown,
    treeReply: unknown,
    blankCall: unknown,
    blankReply: unknown,
    blankCommit: unknown,
  };
  let target, caller, guardian, request, loader, ackLoader, commitLoader;
  let lastTrackedId = -1;
  let stopped = false,
    inspected = false,
    invalidPoll = false,
    firstPoll = unknown,
    lastPoll = unknown;

  function stop() {
    stopped = true;
    privateSessions.clear();
    armed.clear();
    pending.clear();
    target = caller = guardian = request = loader = ackLoader = commitLoader = undefined;
  }

  function track(m, kind) {
    if (pending.size >= 16 || m.id <= lastTrackedId) return stop();
    lastTrackedId = m.id;
    if (!id(m.sessionId) && m.sessionId !== undefined) return;
    pending.set(m.id, { kind, session: m.sessionId });
  }

  function sent(m) {
    if (!Number.isSafeInteger(m.id)) return;
    if (pending.has(m.id)) return stop();
    const { method, params: p = {}, sessionId: s } = m;
    if (m.id < 2 ** 30) return;
    if (
      method === 'Target.attachToTarget' &&
      s === undefined &&
      p.targetId === target &&
      p.flatten === true
    )
      return track(m, 'attach');
    if (!privateSessions.has(s)) return;
    if (method === 'Fetch.enable' || method === 'Fetch.disable') {
      if (s === guardian) return stop();
      armed.delete(s);
      const pattern = p.patterns?.[0];
      if (
        method === 'Fetch.enable' &&
        Array.isArray(p.patterns) &&
        p.patterns.length === 1 &&
        pattern?.urlPattern === '*' &&
        pattern.resourceType === 'Document' &&
        pattern.requestStage === 'Request'
      )
        track(m, 'arm');
      return;
    }
    if (s !== guardian) return;
    if (
      method === 'Fetch.failRequest' &&
      p.requestId === request &&
      p.errorReason === 'BlockedByClient'
    ) {
      if (fields.failCall === true) return stop();
      fields.failCall = true;
      track(m, 'fail');
    } else if (method === 'Page.getFrameTree' && loader && fields.treeAfterError !== true) {
      fields.treeAfterError = true;
      track(m, 'tree');
    } else if (method === 'Page.navigate' && p.url === blank) {
      if (fields.blankCall === true) return stop();
      fields.blankCall = true;
      track(m, 'blank');
    }
  }

  function reply(m) {
    const t = pending.get(m.id);
    if (!t) return;
    pending.delete(m.id);
    if (m.sessionId !== t.session) return;
    const r = m.result;
    if (t.kind === 'attach') {
      if (!m.error && id(r?.sessionId)) {
        if (privateSessions.size >= 4 || privateSessions.has(r.sessionId) || r.sessionId === caller)
          return stop();
        privateSessions.add(r.sessionId);
      }
      return;
    }
    if (!privateSessions.has(t.session)) return;
    const ack = r && typeof r === 'object' && !Array.isArray(r) && Object.keys(r).length === 0;
    if (t.kind === 'arm') {
      if (!m.error && ack) armed.add(t.session);
      return;
    }
    if (t.session !== guardian) return;
    const result = (ok) => (m.error ? 'error' : ok ? 'matched' : 'other-reply');
    if (t.kind === 'fail') fields.failReply = result(ack);
    if (t.kind === 'tree') {
      const tree = r?.frameTree,
        f = tree?.frame;
      fields.treeReply = result(
        f?.id === target &&
          f.parentId === undefined &&
          f.loaderId === loader &&
          f.url === errorPage &&
          f.unreachableUrl === destination &&
          ['null', '://', ''].includes(f.securityOrigin) &&
          (tree.childFrames === undefined ||
            (Array.isArray(tree.childFrames) && tree.childFrames.length === 0))
      );
    }
    if (t.kind === 'blank') {
      fields.blankReply = result(r?.frameId === target && !r.errorText && !r.isDownload);
      if (fields.blankReply === 'matched' && id(r.loaderId)) {
        ackLoader = r.loaderId;
        if (commitLoader === ackLoader) fields.blankCommit = true;
      }
    }
  }

  function incoming(m) {
    const { method, params: p = {}, sessionId: s } = m;
    if (!method && Number.isSafeInteger(m.id)) return reply(m);
    if (
      method === 'Target.detachedFromTarget' &&
      (privateSessions.has(p.sessionId) || (caller && p.sessionId === caller))
    )
      return stop();
    if (method === 'Target.targetDestroyed' && p.targetId === target) return stop();
    if (!caller || !privateSessions.has(s) || !armed.has(s) || s === caller) return;
    if (
      method === 'Fetch.requestPaused' &&
      p.frameId === target &&
      id(p.requestId) &&
      p.request?.url === destination &&
      p.resourceType === 'Document' &&
      p.responseStatusCode === undefined &&
      p.responseErrorReason === undefined
    ) {
      if (guardian) return stop();
      guardian = s;
      request = p.requestId;
      fields.guardianPause = true;
    }
    if (s !== guardian || method !== 'Page.frameNavigated') return;
    const f = p.frame;
    if (f?.id !== target || f.parentId !== undefined) return;
    if (f.url === errorPage && f.unreachableUrl === destination && id(f.loaderId)) {
      if (loader && loader !== f.loaderId) return stop();
      loader = f.loaderId;
      fields.errorCommit = true;
    } else if (
      f.url === blank &&
      loader &&
      fields.blankCall === true &&
      id(f.loaderId) &&
      f.loaderId !== loader &&
      !f.unreachableUrl &&
      !f.unreachableURL
    ) {
      commitLoader = f.loaderId;
      if (ackLoader === commitLoader) fields.blankCommit = true;
    } else stop();
  }

  function note(outgoing, text) {
    if (stopped || !target) return;
    if (typeof text !== 'string' || text.length > 65536) return stop();
    try {
      const m = JSON.parse(text);
      (outgoing ? sent : incoming)(m);
    } catch {
      stop();
    }
  }

  return {
    select(walker) {
      if (target || !id(walker)) return stop();
      target = walker;
    },
    attached(walker, callId, m) {
      const session = m?.result?.sessionId;
      if (
        !target ||
        target !== walker ||
        caller ||
        m?.error ||
        !Number.isSafeInteger(callId) ||
        callId >= 2 ** 30 ||
        m?.id !== callId ||
        m.sessionId !== undefined ||
        !id(session) ||
        privateSessions.has(session)
      )
        return stop();
      caller = session;
    },
    observe(connection) {
      const send = connection.send;
      let receive = connection.onmessage;
      connection.send = function (text, ...args) {
        note(true, text);
        return send.call(this, text, ...args);
      };
      Object.defineProperty(connection, 'onmessage', {
        configurable: true,
        set(fn) {
          receive = fn;
        },
        get() {
          return (
            receive &&
            function (text, ...args) {
              note(false, text);
              return receive.call(this, text, ...args);
            }
          );
        },
      });
      return connection;
    },
    isBlank: (m) => m?.result?.result?.value === blank,
    poll(session, pollId, m) {
      if (
        !caller ||
        stopped ||
        caller !== session ||
        !Number.isSafeInteger(pollId) ||
        m?.id !== pollId ||
        m.sessionId !== session
      )
        invalidPoll = true;
      const value = m?.result?.result?.value;
      const category = m?.error
        ? 'error'
        : m?.result?.exceptionDetails
          ? 'exception'
          : value === undefined
            ? 'no-value'
            : value === blank
              ? 'blank'
              : 'other-value';
      lastPoll = invalidPoll ? unknown : category;
      if (!inspected) firstPoll = lastPoll;
      inspected = true;
    },
    summary() {
      return Object.fromEntries(
        Object.entries({ ...fields, firstPoll, lastPoll }).map(([k, v]) => [
          k,
          stopped ? unknown : v,
        ])
      );
    },
  };
}

export const walkerSetup = (setup) => `(...args) => (${setup})((${walkerEvidence})(...args))`;

export async function withWalkerEvidence(check, summary, emit) {
  try {
    return await check();
  } catch (error) {
    try {
      const raw = summary();
      const row = {};
      for (const key of [
        'guardianPause',
        'failCall',
        'errorCommit',
        'treeAfterError',
        'blankCall',
        'blankCommit',
      ])
        row[key] = raw?.[key] === true ? true : 'unmeasured';
      for (const key of ['failReply', 'treeReply', 'blankReply'])
        row[key] = ['error', 'matched', 'other-reply'].includes(raw?.[key])
          ? raw[key]
          : 'unmeasured';
      for (const key of ['firstPoll', 'lastPoll'])
        row[key] = ['error', 'exception', 'no-value', 'blank', 'other-value'].includes(raw?.[key])
          ? raw[key]
          : 'unmeasured';
      emit(row);
    } catch {}
    throw error;
  }
}
