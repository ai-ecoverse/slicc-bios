import assert from 'node:assert/strict';
import { GUARD_IDS, guardProtected } from '../../src/seed/guard.js';

export const OWN = 'http://localhost:5710';
export const SEVEN = 'https://seven.sliccy.ai/chat/7f3a';
export const VAULT = 'https://vault.sliccy.ai/unlock';
export const ORDINARY = 'https://ordinary.example/page';
export const OTHER = 'https://other.example/next';
export const IDNA_ZONE = ['https', 'http'].flatMap((scheme) =>
  ['xn--a', 'xn--1ug', '\u200d'].map((label) => {
    const host = `${label}.sliccy.ai`;
    const origin = `${scheme}://${host}`;
    const unicode = label === '\u200d';
    return {
      host,
      origin,
      frameOrigin: unicode ? `${scheme}://sliccy.ai` : origin,
      seven: !unicode && scheme === 'https',
    };
  })
);
export const flush = () => new Promise((resolve) => setImmediate(resolve));
const originOf = (url) => URL.parse(url)?.origin ?? 'null';

export function fakeBrowser(
  t,
  { own = OWN, route, protect = guardProtected, autoContext = true } = {}
) {
  const targets = new Map();
  const sessions = new Map();
  const sent = [];
  const got = [];
  const waiting = new Map();
  const replies = new Map();
  let opened = 0;
  let asked = 0;
  const raw = {
    send(text) {
      const message = JSON.parse(text);
      sent.push(message);
      queueMicrotask(() => answer(message));
    },
    close() {},
  };
  const client = protect(raw, own, new Map(), route);
  client.onmessage = (text) => {
    const message = JSON.parse(text);
    got.push(message);
    waiting.get(message.id)?.(message);
    waiting.delete(message.id);
  };
  t.after(() => client.close());
  const emit = (message) => raw.onmessage(JSON.stringify(message));
  const infoOf = (sessionId, targetId) =>
    targets.get(targetId ?? sessions.get(sessionId)?.targetId);

  function page(targetId, url, { type = 'page', frames, history, ...extra } = {}) {
    const info = { targetId, type, url, title: targetId, attached: false, ...extra };
    const target = {
      info,
      frames: frames ?? [
        { id: targetId, url, securityOrigin: originOf(url), loaderId: `${targetId}/1` },
      ],
      history: history ?? [url],
      cookies: [],
    };
    targets.set(targetId, target);
    return target;
  }

  function open(targetId, parentId, by) {
    const sessionId = `${by}-${targetId}-${++opened}`;
    sessions.set(sessionId, { targetId, by });
    emit({
      method: 'Target.attachedToTarget',
      ...(parentId ? { sessionId: parentId } : {}),
      params: { sessionId, targetInfo: targets.get(targetId).info, waitingForDebugger: false },
    });
    return sessionId;
  }

  function tree(frames) {
    const nodes = new Map(frames.map((frame) => [frame.id, { frame, childFrames: [] }]));
    for (const frame of frames)
      if (frame.parentId) nodes.get(frame.parentId)?.childFrames.push(nodes.get(frame.id));
    return nodes.get(frames.find((frame) => !nodes.has(frame.parentId)).id);
  }

  function replay(sessionId, frame) {
    if (!autoContext) return;
    const context = {
      id: 1,
      uniqueId: `${frame.id}:${frame.loaderId}`,
      name: '',
      origin: frame.securityOrigin ?? originOf(frame.url),
      auxData: { frameId: frame.id, isDefault: true, type: 'default' },
    };
    emit({ method: 'Runtime.executionContextCreated', sessionId, params: { context } });
  }

  const defaults = {
    'Runtime.enable': (_, sessionId) => {
      const frame = infoOf(sessionId)?.frames?.[0];
      if (frame && sessions.get(sessionId)?.by === 'guard') replay(sessionId, frame);
      return {};
    },
    'Target.getTargets': () => ({ targetInfos: [...targets.values()].map(({ info }) => info) }),
    'Target.getTargetInfo': ({ targetId }, sessionId) => ({
      targetInfo: infoOf(sessionId, targetId)?.info ?? { targetId: 'browser', type: 'browser' },
    }),
    'Target.attachToTarget': ({ targetId }, sessionId, id) => {
      if (!targets.has(targetId)) return { error: { code: -32602, message: 'No target' } };
      return { sessionId: open(targetId, undefined, id >= GUARD_IDS ? 'guard' : 'client') };
    },
    'Target.detachFromTarget': ({ sessionId }) => {
      const entry = sessions.get(sessionId);
      sessions.delete(sessionId);
      if (entry)
        emit({
          method: 'Target.detachedFromTarget',
          params: { sessionId, targetId: entry.targetId },
        });
      return {};
    },
    'Target.setAutoAttach': ({ autoAttach }, sessionId) => {
      if (autoAttach && sessionId === undefined)
        for (const { info } of targets.values())
          if (info.type === 'page') queueMicrotask(() => open(info.targetId, undefined, 'client'));
      return {};
    },
    'Target.setDiscoverTargets': () => {
      for (const { info } of targets.values())
        queueMicrotask(() =>
          emit({ method: 'Target.targetCreated', params: { targetInfo: info } })
        );
      return {};
    },
    'Target.createTarget': ({ url }) => {
      const targetId = `created-${++opened}`;
      page(targetId, url);
      return { targetId };
    },
    'Target.createBrowserContext': () => ({ browserContextId: `context-${++opened}` }),
    'Page.getFrameTree': (_, sessionId) => ({ frameTree: tree(infoOf(sessionId).frames) }),
    'Page.getNavigationHistory': (_, sessionId) => {
      const { history } = infoOf(sessionId);
      const entries = history.map((url, i) => ({ id: i + 1, url, title: url }));
      return { currentIndex: entries.length - 1, entries };
    },
    'Network.getAllCookies': (_, sessionId) => ({ cookies: infoOf(sessionId).cookies }),
    'Storage.getCookies': () => ({ cookies: [...targets.values()].flatMap((t) => t.cookies) }),
    'Runtime.evaluate': () => ({ result: { type: 'string', value: 'ordinary content' } }),
    'Page.captureScreenshot': () => ({ data: 'AAAA' }),
    'Page.printToPDF': () => ({ stream: 'stream-1' }),
  };

  function answer(message) {
    const { id, method, params = {}, sessionId } = message;
    const reply = replies.get(method) ?? defaults[method];
    if (reply === 'hold') return;
    const result = reply ? reply(params, sessionId, id) : {};
    const payload = result?.error ? { error: result.error } : { result };
    emit({ id, ...(sessionId ? { sessionId } : {}), ...payload });
  }

  function request(method, params = {}, sessionId) {
    const id = ++asked;
    const answered = new Promise((resolve) => waiting.set(id, resolve));
    client.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
    return answered;
  }

  async function attach(targetId) {
    const reply = await request('Target.attachToTarget', { targetId, flatten: true });
    assert.equal(reply.error, undefined, `the guard attaches ${targetId}`);
    await flush();
    return reply.result.sessionId;
  }

  const sessionsOf = (targetId, by) =>
    [...sessions].filter(([, entry]) => entry.targetId === targetId && entry.by === by);
  const guardian = (targetId) => sessionsOf(targetId, 'guard')[0]?.[0];

  function navigate(targetId, url, { by = 'guard', frame = {} } = {}) {
    const target = targets.get(targetId);
    target.info.url = url;
    const loaderId = `${targetId}/${target.history.length + 1}`;
    const navigated = { id: targetId, url, securityOrigin: originOf(url), loaderId, ...frame };
    target.frames = [navigated, ...target.frames.filter((f) => f.parentId && f.id !== targetId)];
    target.history.push(url);
    for (const [sessionId] of sessionsOf(targetId, by)) {
      emit({
        method: 'Page.frameNavigated',
        sessionId,
        params: { frame: navigated, type: 'Navigation' },
      });
      replay(sessionId, navigated);
    }
  }

  return {
    client,
    targets,
    sessions,
    sent,
    got,
    replies,
    emit,
    drop: (why) => raw.onclose(why),
    page,
    open,
    request,
    attach,
    guardian,
    navigate,
    forwarded: (method, since = 0) =>
      sent.slice(since).filter((m) => m.method === method && !(m.id >= GUARD_IDS)),
    internal: (method, since = 0) =>
      sent.slice(since).filter((m) => m.method === method && m.id >= GUARD_IDS),
    events: (method, since = 0) => got.slice(since).filter((m) => m.method === method),
  };
}

export async function refused(browser, method, params, sessionId, expected) {
  const before = browser.sent.length;
  const reply = await browser.request(method, params, sessionId);
  assert.ok(reply.error, `${method} is refused`);
  if (expected instanceof RegExp) assert.match(reply.error.message, expected);
  else if (expected !== undefined) assert.equal(reply.error.message, expected);
  assert.equal(browser.forwarded(method, before).length, 0, `${method} never reaches the browser`);
  return reply;
}

export async function passed(browser, method, params, sessionId) {
  const before = browser.sent.length;
  const reply = await browser.request(method, params, sessionId);
  assert.equal(reply.error, undefined, `${method} passes: ${reply.error?.message}`);
  assert.equal(browser.forwarded(method, before).length, 1, `${method} reaches the browser`);
  return reply;
}
