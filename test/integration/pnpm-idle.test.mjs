import assert from 'node:assert/strict';
import { mock, test } from 'node:test';
import { LIMIT as RUNTIMES } from '../../src/seed/runtime-project.js';
import { idleLimit } from '../../src/seed/tools.js';
import { CEILING, pnpm, STALL, useKernelFiles } from '../../src/seed/update.js';

function quietPnpm(t) {
  mock.timers.enable({ apis: ['setInterval', 'Date'], now: 0 });
  t.after(() => mock.timers.reset());
  const runs = [];
  const stops = [];
  let heard = () => {};
  const kernel = {
    run: (command, options) =>
      new Promise((resolve) => {
        runs.push({ command, options, resolve });
        heard();
      }),
  };
  const begun = (count) =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error(`waited 5 s for pnpm run ${count} and saw ${runs.length} runs`)),
        5000
      );
      heard = () => {
        if (runs.length < count) return;
        clearTimeout(timer);
        resolve();
      };
      heard();
    });
  useKernelFiles({
    stop: async (what) => {
      stops.push(what);
      runs.at(-1).resolve({ status: 143, stderr: 'Terminated\n' });
    },
  });
  t.after(() => useKernelFiles(null));
  const start = (limit) => {
    const ran = pnpm(kernel, '/opt/slicc/tools', () => {}, null, ['pnpm', 'install'], false, limit);
    ran.catch(() => {});
    return ran;
  };
  return { runs, stops, start, begun };
}

const TOOLS = idleLimit();

for (const [what, limit] of [
  ["the BIOS packages update's pnpm", STALL],
  ["a tools round's pnpm", TOOLS],
  ["a runtime project's pnpm", RUNTIMES],
])
  test(`${what} that writes nothing for 3 min is stopped, and fails saying pnpm wrote nothing for 180 s; output restarts the count`, async (t) => {
    const pnpmRun = quietPnpm(t);
    const ran = pnpmRun.start(limit);
    await pnpmRun.begun(1);
    const [{ command, options }] = pnpmRun.runs;
    assert.deepEqual(command, ['timeout', '-k', '10', String(CEILING), 'pnpm', 'install']);
    mock.timers.tick(170_000);
    options.onStdout('Progress: resolved 12, reused 12, downloaded 0, added 0\n');
    mock.timers.tick(175_000);
    assert.deepEqual(pnpmRun.stops, []);
    mock.timers.tick(5_000);
    assert.deepEqual(pnpmRun.stops, [{ argv: command, since: 0, uid: 0 }]);
    await assert.rejects(ran, (error) => {
      assert.equal(error.message, 'pnpm wrote nothing for 180 s');
      assert.match(error.log, /^Progress: resolved 12, .*\nTerminated\n$/);
      return true;
    });
  });

test('a pnpm run without an idle limit runs plain pnpm with no watchdog, however long it stays quiet', async (t) => {
  const pnpmRun = quietPnpm(t);
  const unbounded = pnpmRun.start(0);
  await pnpmRun.begun(1);
  assert.deepEqual(pnpmRun.runs[0].command, ['pnpm', 'install']);
  mock.timers.tick(60 * 60 * 1000);
  assert.deepEqual(pnpmRun.stops, []);
  pnpmRun.runs[0].resolve({ status: 0, stderr: '' });
  await unbounded;
});
