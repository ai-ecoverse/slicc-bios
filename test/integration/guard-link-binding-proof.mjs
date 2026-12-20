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
  return {
    sent({ method, params = {}, sessionId, id }) {
      if (method === 'Runtime.addBinding') calls.push({ method, name: params.name });
      if (method === 'Page.getFrameTree') pending.set(key(sessionId, id), { method });
      if (method !== 'Runtime.evaluate' || !params.throwOnSideEffect) return;
      const name = /^!\("([\w-]+)" in this\)$/.exec(params.expression)?.[1];
      if (!name) return;
      const frame = frames.get(sessionId);
      const ctx = [...list(sessionId).values()].find((c) => c.uniqueId === params.uniqueContextId);
      const check = { method, name, sessionId };
      calls.push(check);
      if (
        frame?.loaderId &&
        !frame.unreachableUrl &&
        !frame.parentId &&
        ctx?.auxData?.isDefault === true &&
        ctx.auxData.frameId === frame.id &&
        ctx.origin === frame.securityOrigin &&
        ctx.uniqueId
      )
        pending.set(key(sessionId, id), { method, check, ctx, frame });
    },
    received({ method, params = {}, id, sessionId, result, error }) {
      if (method === 'Target.detachedFromTarget') {
        frames.delete(params.sessionId);
        realms.delete(params.sessionId);
      }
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
      const { ctx, frame } = op;
      if (
        !error &&
        !result?.exceptionDetails &&
        result?.result?.type === 'boolean' &&
        result.result.value === true &&
        list(sessionId).get(ctx.id) === ctx &&
        frames.get(sessionId) === frame
      )
        Object.assign(op.check, {
          uniqueId: ctx.uniqueId,
          executionContextId: ctx.id,
          origin: ctx.origin,
          frameId: frame.id,
          loaderId: frame.loaderId,
        });
    },
    calls,
  };
}
