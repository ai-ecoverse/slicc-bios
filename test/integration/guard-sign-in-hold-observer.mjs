import { setTimeout as pause } from 'node:timers/promises';

const popupRows = new Set(['C7.sign-in-hold.held-popup', 'C7.sign-in-hold.ordinary-popup']);

async function openFrom(reader, sessionId, url, params) {
  const deadline = performance.now() + 4000;
  let last;
  do {
    try {
      const { result, exceptionDetails } = await reader.send(
        'Runtime.evaluate',
        { expression: '[location.href, document.readyState]', returnByValue: true },
        sessionId
      );
      if (exceptionDetails)
        throw new Error(`reading the opener document: ${exceptionDetails.text}`);
      const [href, state] = result.value;
      if (href === url && ['interactive', 'complete'].includes(state))
        return await reader.send('Runtime.evaluate', params, sessionId);
      last = new Error(`waiting for sign-in opener ${url}; saw ${href} (${state})`);
    } catch (error) {
      if (error.cdp?.message !== 'Cannot find context with specified id') throw error;
      last = error;
    }
    await pause(25);
  } while (performance.now() < deadline);
  throw last;
}

export function signInHoldObserver(reader, rowId) {
  if (!popupRows.has(rowId)) return reader;
  const targets = new Map();
  const sessions = new Map();
  return {
    ...reader,
    async send(method, params = {}, sessionId) {
      if (
        sessions.has(sessionId) &&
        method === 'Runtime.evaluate' &&
        params.userGesture === true &&
        !Object.hasOwn(params, 'contextId') &&
        !Object.hasOwn(params, 'uniqueContextId') &&
        params.expression?.includes('window.open(')
      )
        return openFrom(reader, sessionId, sessions.get(sessionId), params);

      const result = await reader.send(method, params, sessionId);
      if (method === 'Target.createTarget' && params.newWindow && params.url !== 'about:blank')
        targets.set(result.targetId, params.url);
      if (method === 'Target.attachToTarget' && targets.has(params.targetId))
        sessions.set(result.sessionId, targets.get(params.targetId));
      return result;
    },
  };
}
