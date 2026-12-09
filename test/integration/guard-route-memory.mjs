import { ownerSnapshot } from './guard-owner-snapshot.mjs';

export function routeMemory({ targetId = '1', fallback = () => ({}), announce = false } = {}) {
  const sent = [];
  let attached = 0;
  const frame = {
    id: 'root',
    loaderId: 'generation',
    url: 'https://ordinary.invalid/page',
    securityOrigin: 'https://ordinary.invalid',
  };
  const targetInfo = { targetId, type: 'page', url: frame.url };
  const answer = (method, params = {}, sessionId) => {
    sent.push({ method, params, sessionId });
    if (method === 'Target.getTargetInfo') return { targetInfo };
    if (method === 'Target.attachToTarget')
      return { sessionId: `memory-${targetId}-${++attached}` };
    if (method === 'Page.getFrameTree') return { frameTree: { frame } };
    if (method === 'DOM.getDocument') return { root: { nodeName: '#document', children: [] } };
    if (method === 'DOMSnapshot.captureSnapshot')
      return ownerSnapshot({ nodeName: '#document' }, 'root');
    if (method === 'Runtime.evaluate') return { result: { value: frame.url } };
    if (method === 'Page.getNavigationHistory')
      return { currentIndex: 0, entries: [{ id: 1, url: frame.url, title: 'ordinary' }] };
    return fallback(method, params, sessionId);
  };
  const exchange = (text, deliver) => {
    const { id, method, params, sessionId } = JSON.parse(text);
    const envelope = { id, ...(sessionId ? { sessionId } : {}) };
    try {
      const result = answer(method, params, sessionId);
      if (announce && method === 'Target.attachToTarget')
        deliver({
          method: 'Target.attachedToTarget',
          params: { sessionId: result.sessionId, targetInfo, waitingForDebugger: false },
        });
      deliver({ ...envelope, result });
    } catch (error) {
      deliver({ ...envelope, error: { code: -32000, message: error.message } });
    }
  };
  const raw = {
    send(text) {
      queueMicrotask(() => exchange(text, (message) => raw.onmessage?.(JSON.stringify(message))));
    },
    close() {},
  };
  const extension = (version) =>
    Object.freeze({
      version,
      frames: async () => ({
        version: 2,
        revision: 0,
        rootFrameId: 'root',
        rootLoaderId: 'generation',
        frames: [{ frameId: 0, parentFrameId: -1, kind: 'ordinary' }],
        localFrames: ['root'],
        remoteOwners: [],
      }),
      cdp: Object.freeze({
        on() {
          return () => {};
        },
        async send(method, params, sessionId) {
          return answer(method, params, sessionId);
        },
      }),
    });
  class Socket {
    constructor() {
      queueMicrotask(() => this.onopen?.());
    }
    send(text) {
      queueMicrotask(() =>
        exchange(text, (message) => this.onmessage?.({ data: JSON.stringify(message) }))
      );
    }
    close() {}
  }
  let id = 0;
  async function request(connection, method, params = {}, sessionId) {
    const reply = Promise.withResolvers();
    const current = ++id;
    let timer;
    let last;
    connection.onmessage = (text) => {
      const message = JSON.parse(text);
      last = message.id ?? message.method;
      if (message.id === current) {
        clearTimeout(timer);
        reply.resolve(message);
      }
    };
    timer = setTimeout(
      () => reply.reject(new Error(`waiting for ${method} #${current}; last message: ${last}`)),
      3000
    );
    connection.send(
      JSON.stringify({ id: current, method, params, ...(sessionId ? { sessionId } : {}) })
    );
    return reply.promise;
  }
  const links = (version) => () => ({
    links: new Map([
      [
        'owned',
        {
          label: 'owned',
          peer: { version },
          exit: { browsers: () => [{ id: 'chrome', seven: true }], cdp: async () => raw },
        },
      ],
    ]),
  });
  return { raw, sent, extension, Socket, request, links };
}

export function routeGlobals(t, extension, devtools, Socket) {
  const values = { sliccExtension: extension, crestDevTools: devtools, WebSocket: Socket };
  const saved = new Map(
    Object.keys(values).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)])
  );
  for (const [key, value] of Object.entries(values))
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  t.after(() => {
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
  });
}
