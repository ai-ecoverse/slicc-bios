import { within } from './remote-cdp-waits.mjs';

const MAX_LINE = 256 * 1024;

export function watcherState(child, expected) {
  const initial = Promise.withResolvers();
  const lost = Promise.withResolvers();
  let state = 'starting',
    pending = '',
    stopping = false,
    failed = false;
  const fail = (reason) => {
    if (stopping || failed) return;
    failed = true;
    pending = '';
    state = reason;
    initial.resolve();
    lost.resolve();
  };
  child.once('error', () => fail('process-error'));
  child.once('exit', (code) => fail(code === 3 ? 'exit-no-control' : 'early-exit'));
  child.stdout.once('end', () => fail('output-ended'));
  child.stdout.on('error', () => fail('output-error'));
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    if (stopping || failed) return;
    const lines = (pending + chunk).split('\n');
    pending = lines.pop();
    if (pending.length > MAX_LINE) return fail('oversize');
    for (const line of lines) {
      if (line.length > MAX_LINE) return fail('oversize');
      try {
        const { schema, event, message, retryable } = JSON.parse(line);
        if (schema !== 1) return fail('unexpected-event');
        if (event === 'error') {
          if (retryable === true)
            return fail(
              message === 'the agent is not running'
                ? 'service-open/EOPNOTSUPP/agent-not-running'
                : 'service-open/EOPNOTSUPP/unknown'
            );
          return fail('error/unknown');
        }
        if (event !== expected) return fail(event === 'reconnecting' ? event : 'unexpected-event');
      } catch {
        return fail('invalid-event');
      }
      state = expected;
      initial.resolve();
    }
  });
  const check = () => {
    if (state !== expected) throw new Error(`setup-inconclusive: ${expected} watcher ${state}`);
  };
  return {
    state: () => state,
    check,
    async ready() {
      await within(
        initial.promise,
        60000,
        () => `setup-inconclusive: ${expected} watcher ${state}`
      );
      check();
    },
    lost: lost.promise,
    stop() {
      stopping = true;
      pending = '';
      initial.resolve();
    },
  };
}

export async function whileReady(watchers, run) {
  await Promise.race([
    Promise.all(watchers.map((watcher) => watcher.ready())),
    ...watchers.map((watcher) => watcher.lost.then(watcher.check)),
  ]);
  const check = () => {
    for (const watcher of watchers) watcher.check();
  };
  check();
  try {
    const result = await run(check);
    check();
    return result;
  } catch (error) {
    check();
    throw error;
  }
}
