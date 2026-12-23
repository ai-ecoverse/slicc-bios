import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export function archiveErrorPage(path, row, report, env = process.env) {
  const { RUNNER_TEMP: temp, GITHUB_RUN_ATTEMPT: attempt, SLICC_TEST_RETRY: retry } = env;
  if (
    !temp ||
    !/^\d+$/.test(attempt) ||
    path !== 'link' ||
    row.id !== 'C8.protected-error-page.fragment' ||
    row.target !== 'seven' ||
    row.variant !== 'prompt' ||
    row.observations?.guarded?.preEnabledEventsWithheld !== false
  )
    return;
  const dir = join(temp, 'slicc-flaky', 'failed');
  mkdirSync(dir, { recursive: true });
  const leg = retry === '1' ? 'retry' : 'initial';
  const file = join(dir, `c8-fragment-${attempt}-${leg}.json`);
  writeFileSync(file, JSON.stringify({ failed: [], attempt: Number(attempt), trace: report }));
}

export const tracesErrorPage = (id) => id?.startsWith('C8.protected-error-page');

const labels = (prefix) => {
  const seen = new Map();
  return (id) => {
    if (!id) return undefined;
    if (!seen.has(id)) seen.set(id, `${prefix}${seen.size + 1}`);
    return seen.get(id);
  };
};

export function errorPageTrace(client, reader) {
  const attached = new Map();
  const frames = new Map();
  const samples = new Map();
  const guarded = Object.create(client);
  guarded.send = (method, params, sessionId) => {
    const answer = client.send(method, params, sessionId);
    if (method === 'Target.attachToTarget')
      void answer.then(
        ({ sessionId: child }) => {
          if (child) attached.set(child, params.targetId);
        },
        () => {}
      );
    return answer;
  };
  const observer = Object.create(reader);
  observer.send = (method, params, sessionId) => {
    if (method === 'Runtime.enable') {
      const frame = frames.get(sessionId);
      if (frame && !samples.has(frame.loaderId))
        samples.set(frame.loaderId, { target: frame.id, sessionId, at: client.events.length });
    }
    const answer = reader.send(method, params, sessionId);
    if (method === 'Page.getFrameTree')
      void answer.then(
        (reply) => {
          const frame = reply?.frameTree?.frame;
          frames.set(
            sessionId,
            frame?.unreachableUrl && frame.loaderId
              ? { id: frame.id, loaderId: frame.loaderId }
              : null
          );
        },
        () => {}
      );
    return answer;
  };
  return {
    guarded,
    observer,
    report(row) {
      const frame = row.evidence?.guarded?.errorPage?.errorCommit?.frame;
      if (!frame?.id) return { sampled: false };
      const session = labels('s');
      const loader = labels('d');
      const clientSessions = new Set(
        [...attached].filter(([, target]) => target === frame.id).map(([id]) => id)
      );
      const measured = clientSessions.values().next().value;
      for (const { method, params } of client.events)
        if (method === 'Target.attachedToTarget' && params.targetInfo?.targetId === frame.id)
          clientSessions.add(params.sessionId);
      const events = [];
      for (const [at, { method, params, sessionId }] of client.events.entries()) {
        const child =
          method === 'Target.attachedToTarget' || method === 'Target.detachedFromTarget';
        if (!clientSessions.has(sessionId) && !(child && clientSessions.has(params.sessionId)))
          continue;
        events.push({
          at,
          method,
          session: session(sessionId) ?? 'root',
          child: child ? session(params.sessionId) : undefined,
          loader: loader(
            params.frame?.loaderId ?? params.loaderId ?? params.context?.auxData?.loaderId
          ),
        });
      }
      const transport = client.transportEvents ?? [];
      const related = new Set(clientSessions);
      for (const m of transport)
        if (m.target === frame.id || m.targetInfo?.targetId === frame.id) related.add(m.sessionId);
      const wire = transport
        .filter((m) => related.has(m.sessionId))
        .map((m) => ({
          at: m.clientIndex,
          direction: m.direction,
          method: m.method,
          session: session(m.sessionId),
          errorDocument: m.method === 'Page.frameNavigated' ? m.errorPage : undefined,
        }));
      const documents = [...samples]
        .filter(([, s]) => s.target === frame.id)
        .map(([id, s]) => ({
          at: s.at,
          session: session(s.sessionId),
          loader: loader(id),
        }));
      return {
        sampled: samples.has(frame.loaderId),
        firstLoader: loader(frame.loaderId),
        measured: session(measured),
        documents,
        events,
        wire,
      };
    },
  };
}
