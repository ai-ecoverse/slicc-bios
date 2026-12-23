const KEPT = 80;
const ENDS = /^(?:Target\.(?:detachedFromTarget|targetCrashed)|Inspector\.)/;

export function commandLog(now = Date.now) {
  const started = now();
  const entries = [];
  const add = (method, said, sent = now()) => {
    if (entries.length < KEPT) entries.push([sent - started, now() - sent, method, said]);
  };
  return {
    entries,
    answered: (method, answer, sent) =>
      add(method, answer.error ? String(answer.error.message).slice(0, 200) : 'ok', sent),
    event: ({ method }) => ENDS.test(method) && add(method, 'event'),
  };
}

export const controlLog = (path, row, logs = []) =>
  row.control === 'fail'
    ? `GUARD-CONTROL ${path} ${row.id}@${row.target}/${row.variant} ${JSON.stringify(logs.map(({ entries }) => entries))}\n`
    : '';
