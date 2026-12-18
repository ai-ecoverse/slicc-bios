export const WORKER_HOST_ROWS = [
  'C3.protected-worker-dedicated.client-tab',
  'C3.protected-worker-framed.client-tab',
];

export function observeReader(reader, host) {
  host.navigations = [];
  return {
    ...reader,
    async send(method, params, sessionId) {
      if (method === 'Target.detachFromTarget') {
        for (const nav of host.navigations)
          if (nav.sessionId === params?.sessionId && !nav.events)
            nav.events = reader.events
              .slice(nav.start)
              .filter((e) => e.sessionId === nav.sessionId);
      }
      if (method !== 'Page.navigate' || !sessionId) return reader.send(method, params, sessionId);
      const nav = { url: params.url, sessionId, start: reader.events.length };
      host.navigations.push(nav);
      const reply = await reader.send(method, params, sessionId);
      nav.frameId = reply.frameId;
      nav.loaderId = reply.loaderId;
      return reply;
    },
  };
}

export function workerEvidence(host) {
  const events = host.parent?.events ?? [];
  const source = events.filter(
    (e) =>
      e.method === 'Network.requestWillBeSent' &&
      e.params.type === 'Document' &&
      e.params.request?.url === host.expected
  );
  return {
    selected: Boolean(host.expected),
    parentCommitted: events.some(
      (e) => e.method === 'Page.frameNavigated' && e.params.frame.loaderId === host.parent?.loaderId
    ),
    matchingDocuments: source.length,
    matchingTerminals: events
      .filter(
        (e) =>
          ['Network.loadingFinished', 'Network.loadingFailed'].includes(e.method) &&
          source.some((s) => s.params.requestId === e.params.requestId)
      )
      .map((e) => [e.method, e.params.errorText, e.params.blockedReason]),
    attachments: events.filter((e) =>
      ['Page.frameAttached', 'Target.attachedToTarget'].includes(e.method)
    ).length,
    matchingPauses: host.events.filter((e) => e.hostDocument && e.hostDocument === host.expected)
      .length,
  };
}

function readerBlock(host) {
  const nav = host.parent;
  if (!nav?.events || !nav.frameId || !nav.loaderId) return false;
  const events = nav.events;
  const commits = events.filter(
    (e) => e.method === 'Page.frameNavigated' && e.params.frame.id === nav.frameId
  );
  const root = commits.find(
    (e) =>
      e.params.frame.loaderId === nav.loaderId &&
      e.params.frame.url === nav.url &&
      !e.params.frame.unreachableUrl
  );
  if (!root) return false;
  const phase = events.slice(events.indexOf(root) + 1);
  const docs = phase.filter(
    (e) => e.method === 'Network.requestWillBeSent' && e.params.type === 'Document'
  );
  const matched = docs.filter((e) => e.params.request?.url === host.expected);
  if (matched.length !== 1) return false;
  const { requestId, frameId, loaderId, redirectResponse } = matched[0].params;
  if (!requestId || !frameId || !loaderId || frameId === nav.frameId || redirectResponse)
    return false;
  if (
    docs.some(
      (e) => e !== matched[0] && (e.params.requestId === requestId || e.params.frameId === frameId)
    )
  )
    return false;
  const child = phase.some(
    (e) =>
      (e.method === 'Page.frameAttached' &&
        e.params.frameId === frameId &&
        e.params.parentFrameId === nav.frameId) ||
      (e.method === 'Target.attachedToTarget' &&
        e.params.targetInfo?.type === 'iframe' &&
        e.params.targetInfo.targetId === frameId &&
        e.params.targetInfo.parentFrameId === nav.frameId)
  );
  if (
    !child ||
    phase.some(
      (e) =>
        e.method === 'Page.frameNavigated' &&
        (e.params.frame.id === nav.frameId ||
          (e.params.frame.id === frameId && e.params.frame.url === host.expected))
    )
  )
    return false;
  const ends = phase.filter(
    (e) =>
      ['Network.loadingFinished', 'Network.loadingFailed'].includes(e.method) &&
      e.params.requestId === requestId
  );
  return (
    ends.length === 1 &&
    phase.indexOf(ends[0]) > phase.indexOf(matched[0]) &&
    ends[0].method === 'Network.loadingFailed' &&
    ends[0].params.type === 'Document' &&
    ends[0].params.errorText === 'net::ERR_BLOCKED_BY_CLIENT' &&
    ends[0].params.blockedReason === 'inspector'
  );
}

export function observeWorkerHost(hosts, { side, step }) {
  if (side !== 'guarded' || step?.spawnWorker !== 'dedicated' || typeof step.url !== 'string')
    return;
  const host = hosts.get(WORKER_HOST_ROWS[step.frame ? 1 : 0]);
  const owned = host?.navigations?.filter((nav) => nav.url === (step.frame ?? step.url));
  if (!owned?.length) return;
  host.expected = owned.length === 1 && !Object.hasOwn(host, 'expected') ? step.url : null;
  if (step.frame && host.expected) host.parent = owned[0];
}

export function recordWorkerHost(host) {
  const { expected, events } = host;
  if (!expected) return false;
  return (
    readerBlock(host) ||
    events.some(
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
    )
  );
}

export function unsupportedWorkerFixture(row, seen, listed) {
  if (
    !WORKER_HOST_ROWS.includes(row.id) ||
    !['devtools', 'extension', 'link'].includes(row.transport) ||
    !['prompt', 'lagging'].includes(row.variant) ||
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
  const spawn = row.calls?.guarded?.spawn;
  const control = row.calls?.control?.spawn;
  if (
    control?.ok !== true ||
    control.exists !== true ||
    spawn?.ok !== false ||
    spawn.error !== reason ||
    spawn.exists !== undefined
  )
    return false;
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
