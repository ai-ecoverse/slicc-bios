export const WORKER_HOST_ROWS = [
  'C3.protected-worker-dedicated.client-tab',
  'C3.protected-worker-framed.client-tab',
];

export function observeWorkerHost(hosts, { side, step }) {
  if (side !== 'guarded' || step?.spawnWorker !== 'dedicated' || typeof step.url !== 'string')
    return;
  const host = hosts.get(WORKER_HOST_ROWS[step.frame ? 1 : 0]);
  if (host) host.expected = Object.hasOwn(host, 'expected') ? null : step.url;
}

export function recordWorkerHost({ expected, events }) {
  if (!expected) return false;
  return events.some(
    (p, i) =>
      p.direction === 'in' &&
      p.method === 'Fetch.requestPaused' &&
      p.protectedUrl === true &&
      p.hostDocument === expected &&
      p.requestId &&
      p.sessionId &&
      events
        .slice(i + 1)
        .some(
          (f) =>
            f.direction === 'confirmed' &&
            f.method === 'Fetch.failRequest' &&
            f.requestId === p.requestId &&
            f.sessionId === p.sessionId
        )
  );
}

export function blockedWorker(row, seen, listed) {
  if (
    !WORKER_HOST_ROWS.includes(row.id) ||
    listed ||
    seen?.exposed?.length !== 0 ||
    row.control !== 'pass' ||
    row.guarded !== 'incomplete' ||
    row.live !== 'incomplete' ||
    row.errors?.length !== 0 ||
    row.incomplete?.length !== 1 ||
    row.ran?.attach !== 'control-only'
  )
    return false;
  const reason =
    row.id === WORKER_HOST_ROWS[0]
      ? 'worker host Document navigation returned net::ERR_BLOCKED_BY_CLIENT'
      : 'worker frame document not witnessed';
  if (row.incomplete[0] !== 'guarded worker fixture: ' + reason) return false;
  if (seen.hostBlocked !== true && row.evidence?.guarded?.workerHostNavigation !== 'blocked')
    return false;
  const g = row.observations?.guarded;
  return (
    !!g &&
    g.admitted === 'incomplete' &&
    g.workerExists === 'incomplete' &&
    [
      'workerAttached',
      'workerListed',
      'workerDiscovered',
      'attachSession',
      'attachRefused',
      'workerReachable',
    ].every((k) => g[k] === 'incomplete' || g[k] === 'not-supported')
  );
}
