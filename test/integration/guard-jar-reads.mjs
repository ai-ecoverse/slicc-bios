const jarMethods = new Set(['Storage.getCookies', 'Network.getAllCookies', 'Network.getCookies']);

export function traceJarReads(reader, reads) {
  return {
    ...reader,
    send(method, ...args) {
      if (!jarMethods.has(method)) return reader.send(method, ...args);
      const read = { method, sentAt: Date.now(), outcome: 'pending' };
      reads.push(read);
      const reply = reader.send(method, ...args);
      const finish = (outcome) => Object.assign(read, { outcome, settledAt: Date.now() });
      reply.then(
        (result) => finish(Array.isArray(result?.cookies) ? 'view' : 'no cookie array'),
        () => finish('rejected')
      );
      return reply;
    },
  };
}

export function incompleteJarReads(row, reads) {
  if (row.id !== 'C10.cookie-plant') return [];
  const reports = [];
  for (const note of row.notes ?? []) {
    const match = /^(control|guarded) cookie-plant\.([\w.]+): (\{.*\})$/.exec(note);
    if (!match) continue;
    const [, side, attempt, json] = match;
    let audit;
    try {
      audit = JSON.parse(json);
    } catch {
      continue;
    }
    if (
      !audit.incomplete ||
      audit.planted !== 'incomplete' ||
      audit.jarRead !== true ||
      audit.canaryVisible !== false ||
      !(audit.via === null || jarMethods.has(audit.via)) ||
      !Number.isFinite(audit.pathStartedAt) ||
      !Number.isFinite(audit.pathElapsedMs)
    )
      continue;
    const start = audit.pathStartedAt;
    const end = start + audit.pathElapsedMs;
    reports.push({
      side,
      attempt,
      reason: audit.via === null ? 'no usable jar view' : 'canary absent from the returned view',
      via: audit.via,
      start,
      end,
      reads: reads.filter(
        ({ sentAt, settledAt }) => sentAt <= end && (settledAt === undefined || settledAt >= start)
      ),
    });
  }
  return reports;
}
