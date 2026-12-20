export function startupTrace() {
  const frames = new Map();
  const pending = new Map();
  const ring = [];
  const at = (m) => `${m.sessionId}/${m.id}`;
  const track = new Set([
    'Runtime.evaluate',
    'Page.getFrameTree',
    'Page.frameNavigated',
    'Page.frameStartedNavigating',
    'Runtime.executionContextCreated',
    'Runtime.executionContextsCleared',
    'Runtime.executionContextDestroyed',
    'Fetch.requestPaused',
    'Target.detachedFromTarget',
  ]);
  const add = (entry) => {
    ring.push(entry);
    if (ring.length > 90) ring.shift();
  };
  return {
    note(dir, m) {
      if (!m.method) {
        const call = pending.get(at(m));
        if (!call) return;
        pending.delete(at(m));
        add([
          dir,
          m.sessionId,
          call,
          m.error?.message ?? (m.result?.exceptionDetails ? 'exception' : 'answered'),
          m.result?.frameTree?.frame?.loaderId,
        ]);
        return;
      }
      if (!track.has(m.method)) return;
      const p = m.params ?? {};
      if (dir === 'out' && m.id !== undefined) pending.set(at(m), m.method);
      if (p.frame?.loaderId) frames.set(m.sessionId, p.frame.loaderId);
      add([
        dir,
        m.sessionId,
        m.method,
        frames.get(m.sessionId),
        p.context?.auxData?.isDefault,
        p.context?.uniqueId ?? p.uniqueContextId,
        p.expression?.includes('stockBoundaryMark') ? 'startup' : undefined,
      ]);
    },
    read: () => ring,
  };
}
