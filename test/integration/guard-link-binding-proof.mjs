export function customHostBindingRefusal(calls, { name, sessionId, frameId, origin }, version) {
  if (version !== '1.96.8' || calls?.length !== 1) return null;
  const [call] = calls;
  if (
    call.name !== name ||
    !sessionId ||
    call.sessionId !== sessionId ||
    !frameId ||
    call.frameId !== frameId ||
    !origin ||
    call.origin !== origin ||
    !call.uniqueId ||
    !call.loaderId ||
    !Number.isSafeInteger(call.executionContextId) ||
    call.executionContextId <= 0 ||
    call.ack ||
    call.refusal?.code !== -32000 ||
    call.refusal.message !==
      "slicc: refused: can't verify the binding in its ordinary isolated world"
  )
    return null;
  return 'https://github.com/ai-ecoverse/slicc-cli/issues/1485';
}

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
      if (method === 'Page.getFrameTree') pending.set(key(sessionId, id), { method });
      if (method !== 'Runtime.addBinding') return;
      const frame = frames.get(sessionId);
      const ctx = list(sessionId).get(params.executionContextId);
      const check = { name: params.name, sessionId, executionContextId: params.executionContextId };
      calls.push(check);
      if (
        Object.keys(params).length === 2 &&
        Number.isSafeInteger(params.executionContextId) &&
        params.executionContextId > 0 &&
        frame?.loaderId &&
        !frame.unreachableUrl &&
        !frame.parentId &&
        ctx?.auxData?.isDefault === true &&
        ctx.auxData.frameId === frame.id &&
        ctx.origin === frame.securityOrigin &&
        ctx.uniqueId
      ) {
        Object.assign(check, {
          uniqueId: ctx.uniqueId,
          origin: ctx.origin,
          frameId: frame.id,
          loaderId: frame.loaderId,
        });
        pending.set(key(sessionId, id), { method, check, ctx, frame });
      }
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
      if (list(sessionId).get(ctx.id) !== ctx || frames.get(sessionId) !== frame) return;
      if (error && result === undefined)
        op.check.refusal = { code: error.code, message: error.message };
      else if (
        !error &&
        result &&
        typeof result === 'object' &&
        !Array.isArray(result) &&
        !Object.keys(result).length
      )
        op.check.ack = true;
    },
    calls,
  };
}
