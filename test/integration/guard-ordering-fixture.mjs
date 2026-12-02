import assert from 'node:assert/strict';
import { ownerSnapshot, treeDocument } from './guard-owner-snapshot.mjs';

const { guardProtected } = await import(process.env.GUARD_SOURCE ?? '../../src/seed/guard.js');

export const ordinary = 'https://ordinary.invalid/page';
export const protectedOrigin = 'https://protected.invalid';
export const failed = `${protectedOrigin}/controller/synthetic-ordering-id`;
export const errorFrame = (id, parentId) => ({
  id,
  ...(parentId ? { parentId } : {}),
  url: 'chrome-error://chromewebdata/',
  securityOrigin: '://',
  unreachableUrl: failed,
});
export const plainFrame = (id, parentId) => ({
  id,
  ...(parentId ? { parentId } : {}),
  url: ordinary,
  securityOrigin: new URL(ordinary).origin,
});
export const flush = () => new Promise((resolve) => setImmediate(resolve));

export function protocol(t, protect = guardProtected) {
  const targets = new Map();
  const sessions = new Map();
  const sent = [];
  const held = [];
  const pending = new Map();
  const delivered = [];
  let next = 0;
  const generations = new Map();
  let distinct = false;
  let hold = () => false;
  let privateFailure = false;
  let inner;
  const raw = {
    send(text) {
      const message = JSON.parse(text);
      sent.push(message);
      if (hold(message)) return void held.push(message);
      queueMicrotask(() =>
        respond(
          message,
          privateFailure && message.id >= 2 ** 30
            ? { error: { code: -32000, message: 'synthetic private failure' } }
            : undefined
        )
      );
    },
    close() {},
    captureGuard(instance) {
      inner = instance;
    },
  };
  const guard = protect(raw, protectedOrigin);
  guard.onmessage = (text) => {
    const message = JSON.parse(text);
    delivered.push(message);
    pending.get(message.id)?.(message);
    pending.delete(message.id);
  };
  t.after(() => guard.close());
  const emit = (message) => raw.onmessage(JSON.stringify(message));
  function respond(message, payload) {
    const { id, method, params = {}, sessionId } = message;
    const targetId = params.targetId ?? sessions.get(sessionId);
    const target = targets.get(targetId);
    if (distinct && sessionId && !sessions.has(sessionId)) {
      emit({
        id,
        sessionId,
        ...(payload ?? { error: { code: -32000, message: 'session closed' } }),
      });
      return;
    }
    let result = {};
    if (method === 'Target.getTargetInfo') result = { targetInfo: target.info };
    if (method === 'Target.attachToTarget') {
      const base = `${id >= 2 ** 30 ? 'guard' : 'client'}-${targetId}`;
      const generation = generations.get(base) ?? 0;
      const attached = distinct && generation ? `${base}-${generation}` : base;
      if (!payload || payload.result?.sessionId === attached) {
        sessions.set(attached, targetId);
        generations.set(base, generation + 1);
      }
      result = { sessionId: attached };
    }
    if (distinct && method === 'Target.detachFromTarget' && !payload?.error)
      sessions.delete(params.sessionId);
    if (method === 'Page.getFrameTree') result = { frameTree: target.tree };
    if (method === 'Page.getNavigationHistory') {
      result = {
        currentIndex: 0,
        entries: [{ id: 1, url: target.info.url, title: target.historyTitle ?? 'ordinary' }],
      };
    }
    if (method === 'DOM.getDocument')
      result = { root: target.dom ?? { nodeId: 1, nodeName: '#document', children: [] } };
    if (method === 'DOMSnapshot.captureSnapshot')
      result = ownerSnapshot(target.dom ?? treeDocument(target.tree), target.tree.frame.id);
    if (method === 'Runtime.evaluate') {
      result = {
        result: {
          value:
            id >= 2 ** 30 && params.expression === 'location.href'
              ? `${target.tree.frame.url}${target.tree.frame.urlFragment ?? ''}`
              : target.tree.frame.url.startsWith('chrome-error:')
                ? failed
                : 'synthetic-content',
        },
      };
    }
    if (method === 'Page.captureScreenshot') result = { data: 'c3ludGhldGlj' };
    emit({ id, ...(sessionId ? { sessionId } : {}), ...(payload ?? { result }) });
  }
  function request(method, params = {}, sessionId, id = ++next) {
    const answer = new Promise((resolve) => pending.set(id, resolve));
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
  function target(id, type = 'page', frame = plainFrame(id), reported) {
    const parentId = reported === undefined ? parentOf(id, type, frame) : reported;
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
  function attached(id, parentSession) {
    const sessionId = `client-${id}`;
    sessions.set(sessionId, id);
    emit({
      method: 'Target.attachedToTarget',
      ...(parentSession ? { sessionId: parentSession } : {}),
      params: { sessionId, targetInfo: targets.get(id).info, waitingForDebugger: false },
    });
    return sessionId;
  }
  const clients = (since = 0) => sent.slice(since).filter((message) => message.id < 2 ** 30);
  function release(message, payload) {
    assert.ok(message, 'a protocol answer is pending');
    held.splice(held.indexOf(message), 1);
    respond(message, payload);
  }
  return {
    targets,
    sessions,
    sent,
    held,
    delivered,
    emit,
    send,
    request,
    target,
    attach,
    attached,
    clients,
    release,
    inner: () => inner,
    distinctSessions() {
      distinct = true;
    },
    privateFailure(value) {
      privateFailure = value;
    },
    hold(fn) {
      hold = fn;
    },
  };
}
