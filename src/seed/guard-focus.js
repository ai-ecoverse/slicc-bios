import { PAINT_WAIT } from './limits.js';

const EMULATE = 'Emulation.setFocusEmulationEnabled';
const GESTURE_MS = 5000;
const releases = new WeakMap();
const BACKGROUND = `slicc: refused: the background tab did not draw a screenshot within ${PAINT_WAIT / 1000} seconds; run playwright-cli tab-select <index> --foreground and retry`;

function gesture({ id, method, params }, session) {
  if (session?.type !== 'page' || id === undefined) return false;
  if (method === 'Input.dispatchMouseEvent') return params.type === 'mouseWheel';
  return (
    method === 'Runtime.callFunctionOn' &&
    params.awaitPromise === true &&
    params.userGesture === true &&
    session.w.isolated.has(params.executionContextId)
  );
}

export function releaseFocus(call) {
  releases.get(call)?.();
}

export async function planCommand(guard, call, session) {
  const check = async () => (await guard.check(call)) ?? (await guard.mixed.plan(call, session));
  const refusal = await check();
  if (refusal || !gesture(call, session)) return refusal;
  const guardian = guard.guardians.get(session.targetId);
  if (!guardian || guard.mixed.strict(guardian, session.targetId)) return null;
  const set = (enabled) => guard.internal(EMULATE, { enabled }, guardian.sessionId);
  guardian.gestures ??= new Set();
  if (!guardian.gestures.size) guardian.focused = set(true);
  guardian.gestures.add(call);
  const timer = setTimeout(() => releaseFocus(call), GESTURE_MS);
  timer.unref?.();
  releases.set(call, () => {
    releases.delete(call);
    clearTimeout(timer);
    guardian.gestures.delete(call);
    if (!guardian.gestures.size) void set(false);
  });
  await guardian.focused;
  return check();
}

export const wrongShot = (method, answer, sessionId) =>
  method === 'Page.captureScreenshot' &&
  answer.id !== undefined &&
  answer.sessionId !== sessionId &&
  !(answer.sessionId === undefined && answer.error?.code === -32001);

export function backgroundShot(guard, { id, method, params, sessionId, project }) {
  if (method !== 'Page.captureScreenshot' || id === undefined || !project?.before?.hidden)
    return false;
  void guard.internal(method, params, sessionId, PAINT_WAIT).then((answer) => {
    if (answer.error?.message === 'timeout') answer.error.message = BACKGROUND;
    guard.serial(() => guard.reply({ ...answer, id, sessionId }));
  });
  return true;
}
