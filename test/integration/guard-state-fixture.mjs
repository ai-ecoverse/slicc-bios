import assert from 'node:assert/strict';

const { guardProtected } = await import(process.env.GUARD_SOURCE ?? '../../src/seed/guard.js');

export { guardProtected };
export const ordinary = 'https://ordinary.invalid/page';
export const protectedOrigin = 'https://protected.invalid';
export const failed = `${protectedOrigin}/controller/synthetic-state-id`;
export const plainFrame = (id, parentId) => ({
  id,
  ...(parentId ? { parentId } : {}),
  url: ordinary,
  securityOrigin: new URL(ordinary).origin,
});
export const errorFrame = (id, parentId) => ({
  id,
  ...(parentId ? { parentId } : {}),
  url: 'chrome-error://chromewebdata/',
  securityOrigin: '://',
  unreachableUrl: failed,
});
export const flush = () => new Promise((resolve) => setImmediate(resolve));

export function rejectingTree(frame) {
  return {
    get frameTree() {
      if (!(new Error().stack ?? '').includes('stranded')) return { frame };
      throw new Error('stranded rejected');
    },
  };
}

export function protocol(t, protect = guardProtected) {
  const targets = new Map();
  const sessions = new Map();
  const sent = [];
  const held = [];
  const navigations = new Map();
  const pending = new Map();
  const key = (id, sessionId) => JSON.stringify([sessionId ?? null, id]);
  const delivered = [];
  let next = 0;
  let hold = () => false;
  let inflate = null;
  const raw = {
    send(text) {
      const message = JSON.parse(text);
      sent.push(message);
      if (hold(message)) return void held.push(message);
      queueMicrotask(() => respond(message));
    },
    close() {},
  };
  const guard = protect(raw, protectedOrigin);
  const receive = raw.onmessage;
  raw.onmessage = (text) => {
    if (!inflate) return receive(text);
    const rewrite = inflate;
    inflate = null;
    const orig = JSON.parse;
    JSON.parse = (value, reviver) => {
      JSON.parse = orig;
      return rewrite(orig(value, reviver));
    };
    try {
      return receive(text);
    } finally {
      JSON.parse = orig;
    }
  };
  guard.onmessage = (text) => {
    const message = JSON.parse(text);
    delivered.push(message);
    pending.get(key(message.id, message.sessionId))?.(message);
    pending.delete(key(message.id, message.sessionId));
  };
  t.after(() => guard.close());
  const emit = (message) => raw.onmessage(JSON.stringify(message));
  function respond(message, payload, live = false) {
    const { id, method, params = {}, sessionId } = message;
    const targetId = params.targetId ?? sessions.get(sessionId);
    const target = targets.get(targetId);
    let result = {};
    if (method === 'Target.getTargetInfo') result = { targetInfo: target?.info };
    if (method === 'Target.getTargets')
      result = { targetInfos: [...targets.values()].map((entry) => entry.info) };
    if (method === 'Target.attachToTarget') {
      const attached = `${id >= 2 ** 30 ? 'guard' : 'client'}-${targetId}`;
      sessions.set(attached, targetId);
      result = { sessionId: attached };
    }
    if (method === 'Page.navigate' && navigations.has(sessionId)) {
      const { frame, title } = navigations.get(sessionId);
      assert.equal(params.url, frame.url);
      assert.ok(frame.id && frame.loaderId);
      target.tree = { frame };
      target.info = { ...target.info, url: frame.url, title };
      for (const [owner, id] of sessions) {
        if (
          id === targetId &&
          sent.some((m) => m.sessionId === owner && m.method === 'Page.enable')
        )
          emit({ method: 'Page.frameNavigated', sessionId: owner, params: { frame } });
      }
      emit({ method: 'Target.targetInfoChanged', params: { targetInfo: target.info } });
      result = { frameId: frame.id, loaderId: frame.loaderId };
    }
    if (method === 'Page.getFrameTree') result = { frameTree: target?.tree };
    if (method === 'Page.getNavigationHistory')
      result = target?.history ?? {
        currentIndex: 0,
        entries: [{ id: 1, url: target?.info.url, title: 'ordinary' }],
      };
    if (method === 'Runtime.evaluate')
      result = { result: { type: 'string', value: 'synthetic-content' } };
    if (method === 'DOM.getDocument')
      result = { root: { nodeId: 1, nodeName: '#document', children: [] } };
    if (method === 'Page.captureScreenshot') result = { data: 'c3ludGhldGlj' };
    const missing =
      target === undefined &&
      ['Target.getTargetInfo', 'Page.getNavigationHistory', 'Page.getFrameTree'].includes(method);
    const answer =
      payload ??
      (missing
        ? { error: { code: -32602, message: 'No target with given id found' } }
        : { result });
    if (live) {
      inflate = (parsed) => {
        const next = { ...parsed };
        if ('result' in answer)
          Object.defineProperty(next, 'result', {
            value: answer.result,
            enumerable: true,
            writable: true,
            configurable: true,
          });
        if ('error' in answer) next.error = answer.error;
        return next;
      };
      emit({ id, ...(sessionId ? { sessionId } : {}), result: {} });
      return;
    }
    emit({ id, ...(sessionId ? { sessionId } : {}), ...answer });
  }
  function request(method, params = {}, sessionId, id = ++next) {
    const answer = new Promise((resolve) => pending.set(key(id, sessionId), resolve));
    guard.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
    return { id, answer };
  }
  const send = (method, params, sessionId) => request(method, params, sessionId).answer;
  function parentOf(id, type, frame) {
    if (type !== 'iframe') return undefined;
    for (const [targetId, entry] of targets)
      if (frame.parentId && entry.tree.frame.id === frame.parentId) return targetId;
    const host = `${id}-host`;
    targets.set(host, {
      info: { targetId: host, type: 'page', url: ordinary },
      tree: { frame: plainFrame(host) },
    });
    return host;
  }
  function target(id, type = 'page', frame = plainFrame(id)) {
    const parentId = parentOf(id, type, frame);
    const entry = {
      info: { targetId: id, type, url: frame.url, ...(parentId ? { parentId } : {}) },
      tree: { frame },
    };
    targets.set(id, entry);
    return entry;
  }
  async function attach(id) {
    const answer = await send('Target.attachToTarget', { targetId: id, flatten: true });
    assert.equal(answer.error, undefined);
    await flush();
    return answer.result.sessionId;
  }
  function release(message, payload, live = false) {
    assert.ok(message, 'a protocol answer is pending');
    held.splice(held.indexOf(message), 1);
    respond(message, payload, live);
  }
  return {
    targets,
    sent,
    held,
    delivered,
    emit,
    send,
    request,
    target,
    attach,
    async navigate(sessionId, frame, title = 'ordinary') {
      assert.ok(!navigations.has(sessionId));
      navigations.set(sessionId, { frame, title });
      try {
        return await send('Page.navigate', { url: frame.url }, sessionId);
      } finally {
        navigations.delete(sessionId);
      }
    },
    release,
    clients: (since = 0) => sent.slice(since).filter((message) => message.id < 2 ** 30),
    attached(id, parentSession, sessionId = `client-${id}`) {
      sessions.set(sessionId, id);
      emit({
        method: 'Target.attachedToTarget',
        ...(parentSession ? { sessionId: parentSession } : {}),
        params: { sessionId, targetInfo: targets.get(id).info, waitingForDebugger: true },
      });
      return sessionId;
    },
    notify(method, params = {}, sessionId) {
      guard.send(JSON.stringify({ method, params, ...(sessionId ? { sessionId } : {}) }));
    },
    hold(fn) {
      hold = fn;
    },
  };
}
