import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';

const ABORTED_TRANSITION =
  'InvalidStateError: Transition was aborted because of invalid state. ViewTransition opt-in disabled';

export const errorsOf = (page) => page.errors.filter((text) => text !== ABORTED_TRANSITION);

export function observeNetwork(cdp) {
  const observed = [];
  const detached = new Set();
  const kinds = new Map();
  const sent = [];
  cdp.on(({ method, params, sessionId }) => {
    if (method === 'Target.attachedToTarget') {
      const { type, url } = params.targetInfo;
      const foreign = /^(?:chrome|chrome-extension|devtools):/.test(url);
      kinds.set(params.sessionId, foreign ? `foreign ${type}` : type);
      if (foreign) return;
      observed.push(
        cdp.send('Network.enable', {}, params.sessionId).then(
          () => null,
          (error) => {
            const state = detached.has(params.sessionId) ? ' detached before enabling' : '';
            return `${type} ${params.sessionId}${state}: ${error.message}`;
          }
        )
      );
      return;
    }
    if (method === 'Target.detachedFromTarget') detached.add(params.sessionId);
    if (method !== 'Network.requestWillBeSent') return;
    const url = URL.parse(params.request.url);
    if (!url || !/^(?:https?|wss?):$/.test(url.protocol)) return;
    sent.push({
      kind: kinds.get(sessionId) ?? 'unknown',
      origin: url.origin,
      path: url.pathname,
      method: params.request.method,
      url: url.href,
    });
  });
  return {
    sent,
    failures: async () => (await Promise.all(observed)).filter(Boolean),
  };
}

export function workerPath(path, { network, installer, bios }) {
  return network.has(path) || (bios && installer.has(path));
}

export function watchVersions(
  cdp,
  origin,
  { timeout = 30000, mark = () => ({}), evidence = () => ({}) } = {}
) {
  const updates = new EventEmitter();
  const versions = new Map();
  const transitions = [];
  const errors = [];
  const off = cdp.on(({ method, params }) => {
    if (method === 'ServiceWorker.workerErrorReported') {
      const { versionId, errorMessage, sourceURL, lineNumber } = params.errorMessage;
      errors.push({ versionId, errorMessage, sourceURL, lineNumber });
    }
    if (method !== 'ServiceWorker.workerVersionUpdated') return;
    for (const version of params.versions) {
      const { versionId, scriptURL, status, runningStatus } = version;
      if (URL.parse(scriptURL)?.origin !== origin) continue;
      const before = versions.get(versionId);
      if (before?.status !== status || before?.runningStatus !== runningStatus)
        transitions.push({ versionId, scriptURL, status, runningStatus });
      versions.set(versionId, version);
    }
    updates.emit('versions');
  });
  const at = () => ({ ...mark(), transitions: transitions.length });
  const report = (since) => ({
    versions: [...versions.values()].map(({ versionId, scriptURL, status, runningStatus }) => ({
      versionId,
      scriptURL,
      status,
      runningStatus,
    })),
    transitions: transitions.slice(since.transitions),
    workerErrors: errors.filter(({ versionId }) => versions.has(versionId)),
    ...evidence(since),
  });
  const wait = async (description, since, find) => {
    const signal = AbortSignal.timeout(timeout);
    try {
      for (;;) {
        const found = find();
        if (found) return found;
        await once(updates, 'versions', { signal });
      }
    } catch (error) {
      throw new Error(`waiting for ${description}: ${JSON.stringify(report(since))}`, {
        cause: error,
      });
    }
  };
  return {
    off,
    transitions,
    mark: at,
    evidence: report,
    async stop(send, status, scriptURL) {
      const { versionId } = await wait(`the ${status} ${scriptURL} version`, at(), () =>
        [...versions.values()].find(
          (version) => version.status === status && version.scriptURL === scriptURL
        )
      );
      const since = at();
      if (versions.get(versionId).runningStatus === 'stopped') return { versionId, since };
      await send('ServiceWorker.stopWorker', { versionId });
      await wait(`version ${versionId} to stop`, since, () =>
        transitions
          .slice(since.transitions)
          .find((seen) => seen.versionId === versionId && seen.runningStatus === 'stopped')
      );
      return { versionId, since };
    },
  };
}

export function offlineRestart({ versionId, transitions, online, network, routes }) {
  const statuses = transitions
    .filter((seen) => seen.versionId === versionId)
    .map(({ runningStatus }) => runningStatus);
  const stopped = statuses.indexOf('stopped');
  const details = JSON.stringify({ statuses, network: network.map(({ line }) => line) });
  assert.ok(
    stopped >= 0 && statuses.indexOf('running', stopped) > stopped,
    `version ${versionId} didn't stop and run again: ${details}`
  );
  assert.equal(online, false, `the page was online: ${details}`);
  const requests = network.filter(({ path }) => routes.includes(path)).length;
  assert.equal(requests, 0, `${requests} network requests for the agent routes: ${details}`);
}
