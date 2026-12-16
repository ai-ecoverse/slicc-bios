import catalog from '@ai-ecoverse/slicc-browsers/catalog.json' with { type: 'json' };
import * as guard from '../../src/seed/guard.js';

export function attachRecorder() {
  const selected = new Set([
    'Target.getTargetInfo',
    'Target.getTargets',
    'Target.attachToTarget',
    'Target.detachFromTarget',
    'Target.setAutoAttach',
    'Target.attachedToTarget',
    'Target.detachedFromTarget',
    'Target.targetInfoChanged',
    'Target.targetDestroyed',
    'Page.getFrameTree',
    'Page.getNavigationHistory',
    'Page.enable',
    'Page.navigate',
    'Page.frameAttached',
    'Page.frameDetached',
    'Page.frameNavigated',
    'Page.frameStartedNavigating',
    'Page.frameStoppedLoading',
    'Page.loadEventFired',
    'DOM.getDocument',
    'DOM.disable',
    'DOM.documentUpdated',
    'Fetch.enable',
    'Network.enable',
    'Network.setBypassServiceWorker',
    'Runtime.executionContextCreated',
    'Runtime.executionContextDestroyed',
    'Runtime.executionContextsCleared',
    'Runtime.runIfWaitingForDebugger',
  ]);
  const methods = new Map();
  const rows = [];
  const failures = new Map();
  const attaches = new Map();
  let next = 0;
  const key = (message) => JSON.stringify([message.sessionId ?? null, message.id]);
  return {
    publicCommand(command) {
      if (command.method !== 'Target.attachToTarget') return false;
      const count = (attaches.get(command.params?.targetId) ?? 0) + 1;
      attaches.set(command.params?.targetId, count);
      return count > 1;
    },
    record(direction, message) {
      const id = key(message);
      if (direction === 'out') methods.set(id, message.method);
      const method = message.method ?? methods.get(id);
      if (direction === 'in' && message.id !== undefined) methods.delete(id);
      if (!selected.has(method) && !message.error) return;
      const seq = next++;
      rows[seq % 1024] = {
        seq,
        at: Date.now(),
        direction,
        method,
        id: message.id,
        sessionId: message.sessionId,
        params: selected.has(method) ? message.params : undefined,
        result: selected.has(method) ? message.result : undefined,
        error: message.error,
      };
    },
    capture(command, answer) {
      if (command?.method !== 'Target.attachToTarget' || !answer.error) return;
      failures.set(command.id, {
        capturedAt: Date.now(),
        command,
        answer,
        truncated: next > 1024,
        records: rows.slice().sort((a, b) => a.seq - b.seq),
      });
    },
    take(id) {
      const report = failures.get(id);
      failures.delete(id);
      return report;
    },
  };
}

export function attachUrl(value) {
  if (typeof value !== 'string' || !value || value === 'null' || value === '://') return value;
  try {
    const url = new URL(value);
    return url.origin === 'null' ? `${url.protocol}//${url.hostname}` : url.origin;
  } catch {
    return 'opaque';
  }
}

const known = new Set(
  Object.values(guard).filter(
    (value) => typeof value === 'string' && value.startsWith('slicc: refused:')
  )
);
const native = new Set([
  'Target closed',
  'Session closed',
  'Session with given id not found.',
  'No target with given id found',
  'No target with given id found.',
  'No frame with given id found',
  'Cannot find context with specified id',
  'Not attached to an active page',
  'Not allowed',
  'Invalid parameters',
  'Target.attachToTarget got no answer through the guard',
]);

function error(value) {
  if (!value) return undefined;
  const message = value.message;
  return {
    code: value.code,
    message:
      known.has(message) ||
      native.has(message) ||
      message === "slicc: refused: target is on seven's origin"
        ? message
        : 'other error',
  };
}

function frame(value) {
  if (!value) return undefined;
  return {
    id: value.id,
    parentId: value.parentId,
    loaderId: value.loaderId,
    url: attachUrl(value.url),
    securityOrigin: attachUrl(value.securityOrigin),
    unreachableUrl: attachUrl(value.unreachableUrl),
  };
}

function tree(value, left = { count: 0 }) {
  if (!value) return undefined;
  if (left.count++ >= 64) return { capped: true };
  return {
    frame: frame(value.frame),
    childFrames: Array.isArray(value.childFrames)
      ? value.childFrames.map((child) => tree(child, left))
      : value.childFrames,
  };
}

function target(value) {
  if (!value) return undefined;
  return {
    targetId: value.targetId,
    type: value.type,
    url: attachUrl(value.url),
    openerId: value.openerId,
    parentId: value.parentId,
    parentFrameId: value.parentFrameId,
    canAccessOpener: value.canAccessOpener,
    browserContextId: value.browserContextId,
  };
}

function owners(root) {
  if (!root) return { root: false };
  const pending = [root];
  const frames = [];
  let count = 0;
  while (pending.length && count++ < 10000) {
    const node = pending.pop();
    if (!node) continue;
    if (node.nodeName === 'IFRAME' || node.nodeName === 'FRAME') {
      const source = (node.attributes ?? []).indexOf('src');
      if (frames.length < 64)
        frames.push({
          frameId: node.frameId,
          contentDocument: Boolean(node.contentDocument),
          source: attachUrl(source < 0 ? undefined : node.attributes[source + 1]),
          documentURL: attachUrl(node.contentDocument?.documentURL),
        });
    }
    pending.push(
      ...(node.children ?? []),
      ...(node.shadowRoots ?? []),
      node.contentDocument,
      node.templateContent
    );
  }
  return { root: true, owners: frames, capped: pending.length > 0 || frames.length === 64 };
}

function message(value) {
  const params = value.params ?? {};
  const result = value.result ?? {};
  return {
    id: value.id,
    method: value.method,
    sessionId: value.sessionId,
    targetId: params.targetId,
    frameId: params.frameId ?? result.frameId,
    parentFrameId: params.parentFrameId,
    loaderId: params.loaderId ?? result.loaderId,
    attached: result.sessionId,
    autoAttach: params.autoAttach,
    waitingForDebugger: params.waitingForDebugger,
    waitForDebuggerOnStart: params.waitForDebuggerOnStart,
    flatten: params.flatten,
    filter: params.filter,
    url: attachUrl(params.url),
    navigationType: params.navigationType,
    frame: frame(params.frame),
    frameTree: tree(result.frameTree),
    targetInfo: target(params.targetInfo ?? result.targetInfo),
    targets: result.targetInfos?.slice(0, 64).map(target),
    placement: result.root
      ? owners(result.root)
      : value.direction === 'in' && value.method === 'DOM.getDocument' && !value.error
        ? { root: false }
        : undefined,
    context: params.context && {
      id: params.context.id,
      origin: attachUrl(params.context.origin),
      frameId: params.context.auxData?.frameId,
      type: params.context.auxData?.type,
      isDefault: params.context.auxData?.isDefault,
    },
    error: error(value.error),
  };
}

export function attachReport(snapshot, details) {
  if (!snapshot) return { ...details, unavailable: true };
  return {
    ...details,
    capturedAt: snapshot.capturedAt,
    truncated: snapshot.truncated,
    command: message(snapshot.command),
    answer: message(snapshot.answer),
    records: snapshot.records.map((row) => ({
      seq: row.seq,
      at: row.at,
      direction: row.direction,
      method: row.method,
      ...message(row),
    })),
  };
}

const SRCDOC_URL = /^about:srcdoc(?:[?#]|$)/i;
const SHAPE_METHODS = new Set([
  'Target.getTargetInfo',
  'Target.getTargets',
  'Target.attachToTarget',
  'Target.detachFromTarget',
  'Target.setAutoAttach',
  'Target.attachedToTarget',
  'Target.detachedFromTarget',
  'Target.targetInfoChanged',
  'Target.targetDestroyed',
  'Page.getFrameTree',
  'Page.enable',
  'Page.frameAttached',
  'Page.frameDetached',
  'Page.frameNavigated',
  'DOM.getDocument',
  'DOM.disable',
  'Runtime.executionContextCreated',
  'Runtime.runIfWaitingForDebugger',
]);
const SHAPE_TYPES = new Set(['page', 'iframe']);

function infos(row) {
  const params = row.params ?? {};
  const result = row.result ?? {};
  return [params.targetInfo, result.targetInfo, ...(result.targetInfos ?? [])].filter(Boolean);
}

const PREFIXES = [
  ...Object.entries(catalog.refusals).map(([key, text]) => [text, `catalog.${key}`]),
  ["slicc: refused: target is on seven's origin", 'legacy.sevenOrigin'],
  ["slicc: refused: slicc can't parse this URL", 'legacy.unparseable'],
  ['slicc: refused: this origin holds sign-in credentials', 'legacy.credentials'],
  ['slicc: refused: this browser connection cannot address another extension', 'legacy.extension'],
  ['slicc: refused: this profile could include an extension', 'legacy.profile'],
  ["slicc: refused: a browser extension's frame", 'legacy.extensionShown'],
  ["slicc: refused: this tab holds a browser extension's frame", 'legacy.extensionPresent'],
  ['slicc: refused: a browser-side navigation to about:', 'legacy.aboutNavigation'],
].sort((a, b) => b[0].length - a[0].length);
const CODES = new Set([-32000, -32001, -32601, -32602]);

function errorKind(value) {
  const text = value?.message;
  if (typeof text !== 'string') return 'unmeasured';
  const code = CODES.has(value.code) ? value.code : 'other';
  const prefix = PREFIXES.find(([start]) => text.startsWith(start));
  const source = prefix
    ? `${prefix[1]}${text === prefix[0] ? '' : '+suffix'}`
    : native.has(text)
      ? 'native'
      : text.startsWith('slicc: refused:')
        ? 'refused-other'
        : text.startsWith('slicc')
          ? 'slicc-other'
          : text.startsWith('{"code"')
            ? 'wrapped'
            : 'other';
  return `${source}/${code}`;
}

const kind = (type) => (SHAPE_TYPES.has(type) ? type : 'unmeasured');

export function attachShape(snapshot) {
  if (!snapshot?.records) return { unmeasured: true };
  const child = snapshot.command?.params?.targetId;
  const records = snapshot.records;
  const parent = records
    .flatMap(infos)
    .find((info) => info.targetId === child && typeof info.parentId === 'string')?.parentId;
  const role = (id) =>
    id === undefined ? 'browser' : id === child ? 'child' : id === parent ? 'parent' : 'other';
  const sessions = new Map();
  const asked = new Map();
  const roles = new Map();
  const first = new Map();
  const steps = [];
  for (const row of records) {
    const method = SHAPE_METHODS.has(row.method) ? row.method : 'unmeasured';
    const key = JSON.stringify([row.sessionId ?? null, row.id]);
    const via =
      row.sessionId === undefined
        ? role(row.params?.targetId)
        : sessions.has(row.sessionId)
          ? role(sessions.get(row.sessionId))
          : 'unmeasured';
    const replied = row.direction === 'in' && row.id !== undefined && roles.get(key);
    const step = [row.direction === 'out' ? 'out' : 'in', method, replied || via];
    if (row.direction === 'out') roles.set(key, via);
    if (row.direction === 'out' && method === 'Target.attachToTarget')
      asked.set(key, row.params?.targetId);
    if (row.direction === 'in' && method === 'Target.attachedToTarget') {
      sessions.set(row.params?.sessionId, row.params?.targetInfo?.targetId);
      step.push(role(row.params?.targetInfo?.targetId), kind(row.params?.targetInfo?.type));
    }
    if (row.direction === 'in' && row.id !== undefined) {
      if (row.error) {
        step.push(errorKind(row.error));
        if (!first.has(step[2])) first.set(step[2], [method, step[3]]);
      }
      else if (method === 'Target.attachToTarget') {
        const session = row.result?.sessionId;
        if (session) sessions.set(session, asked.get(key));
        step.push(session ? 'session' : 'none');
      } else if (method === 'Page.getFrameTree') {
        const root = row.result?.frameTree?.frame;
        step.push({
          srcdoc: SRCDOC_URL.test(root?.url ?? ''),
          opaque: ['null', '://', ''].includes(root?.securityOrigin),
          parented: typeof root?.parentId === 'string',
          loader: typeof root?.loaderId === 'string' && root.loaderId.length > 0,
          unreachable: root?.unreachableUrl !== undefined,
          children: (row.result?.frameTree?.childFrames?.length ?? 0) > 0,
        });
      } else if (method === 'Target.getTargetInfo') {
        const info = row.result?.targetInfo;
        step.push(role(info?.targetId), kind(info?.type), role(info?.parentId));
      } else step.push(method === 'unmeasured' ? 'unmeasured' : 'ok');
    }
    steps.push(step);
  }
  return {
    answer: errorKind(snapshot.answer?.error),
    parentSeen: parent !== undefined,
    truncated: Boolean(snapshot.truncated),
    first: Object.fromEntries(first),
    steps: steps.slice(-120),
  };
}
