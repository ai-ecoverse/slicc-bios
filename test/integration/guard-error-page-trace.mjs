export function errorPageTrace(client, reader) {
  const frames = new Map();
  const samples = new Map();
  const observer = Object.create(reader);
  observer.send = (method, params, sessionId) => {
    if (method === 'Runtime.enable') {
      const loader = frames.get(sessionId);
      if (loader && !samples.has(loader)) samples.set(loader, client.events.length);
    }
    const answer = reader.send(method, params, sessionId);
    if (method === 'Page.getFrameTree')
      void answer.then(
        (reply) => {
          const frame = reply?.frameTree?.frame;
          frames.set(sessionId, frame?.unreachableUrl && frame.loaderId);
        },
        () => {}
      );
    return answer;
  };
  return {
    observer,
    report(row) {
      const frame = row.evidence?.guarded?.errorPage?.errorCommit?.frame;
      const sample = samples.get(frame?.loaderId);
      if (!frame || sample === undefined) return { sampled: false };
      const session = client.events.find(
        (e) =>
          (e.method === 'Target.attachedToTarget' && e.params.targetInfo?.targetId === frame.id) ||
          (e.method === 'Target.detachedFromTarget' && e.params.targetId === frame.id)
      )?.params.sessionId;
      if (!session) return { sampled: true, session: false };
      const commit = client.events.findIndex(
        (e) =>
          e.sessionId === session &&
          e.method === 'Page.frameNavigated' &&
          e.params.frame.loaderId === frame.loaderId
      );
      const methods = new Map();
      for (const e of client.events.slice(commit < 0 ? sample : Math.min(sample, commit))) {
        if (e.sessionId !== session) continue;
        methods.set(e.method, (methods.get(e.method) ?? 0) + 1);
      }
      return { sampled: true, clientCommit: commit >= 0, methods: Object.fromEntries(methods) };
    },
  };
}
