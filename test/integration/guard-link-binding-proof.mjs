export function linkBindingRecorder() {
  const frames = new Map();
  const realms = new Map();
  const pending = new Map();
  const calls = [];
  const key = (sid, id) => JSON.stringify([sid, id]);
  const list = (sid) => {
    if (!realms.has(sid)) realms.set(sid, new Map());
    return realms.get(sid);
  };
  const drop = (sid) => {
    frames.delete(sid);
    realms.delete(sid);
  };
  return {
    sent({ method, params = {}, sessionId, id }) {
      if (method === 'Page.getFrameTree') pending.set(key(sessionId, id), { method, sessionId });
      if (method !== 'Runtime.addBinding') return;
      const ctx = list(sessionId).get(params.executionContextId);
      const frame = frames.get(sessionId);
      const call = {
        name: params.name,
        sessionId,
        id,
        executionContextId: params.executionContextId,
      };
      if (
        Object.keys(params).length === 2 &&
        frame?.loaderId &&
        !frame.unreachableUrl &&
        !frame.parentId &&
        ctx?.auxData?.isDefault === true &&
        ctx.auxData.frameId === frame.id &&
        ctx.origin === frame.securityOrigin &&
        ctx.uniqueId
      )
        Object.assign(call, {
          uniqueId: ctx.uniqueId,
          frameId: frame.id,
          loaderId: frame.loaderId,
          origin: ctx.origin,
        });
      calls.push(call);
      pending.set(key(sessionId, id), { method, call, ctx, frame, sessionId });
    },
    received({ method, params = {}, id, sessionId, error, result }) {
      if (method === 'Target.detachedFromTarget') drop(params.sessionId);
      if (method === 'Runtime.executionContextsCleared') realms.delete(sessionId);
      if (method === 'Runtime.executionContextDestroyed')
        list(sessionId).delete(params.executionContextId);
      if (method === 'Runtime.executionContextCreated')
        list(sessionId).set(params.context.id, params.context);
      if (method === 'Page.frameStartedNavigating' && frames.get(sessionId)?.id === params.frameId)
        frames.delete(sessionId);
      if (method === 'Page.frameNavigated' && !params.frame.parentId)
        frames.set(sessionId, params.frame);
      if (id === undefined) return;
      const k = key(sessionId, id);
      const op = pending.get(k);
      if (!op) return;
      pending.delete(k);
      if (op.method === 'Page.getFrameTree') {
        const frame = result?.frameTree?.frame;
        if (frame) frames.set(sessionId, frame);
        else frames.delete(sessionId);
        return;
      }
      if (
        !op.call.uniqueId ||
        list(sessionId).get(op.call.executionContextId) !== op.ctx ||
        frames.get(sessionId) !== op.frame
      )
        return;
      if (!result && error) op.call.refusal = { code: error.code, message: error.message };
    },
    calls,
  };
}
