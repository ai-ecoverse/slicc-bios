import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  judges,
  KEEPS,
  project,
  restartChat,
  STARTS_FROM,
  startChat,
  UNCHECKED,
  UNLOCKED,
  whileStarting,
} from '../../src/seed/agent.js';
import {
  AGENT,
  agents,
  check,
  checking,
  installed,
  LOCKS,
  made,
  OTHER_LOCK,
  opfs,
  RECEIPT,
  stored,
} from './scrub-boot-fixture.mjs';

test('host version routing, not either release: judges() follows the version the start admitted, so an agent the update check left at 7.16.1 starts without the judge and one it left at 7.17.0 with it, each from a fresh profile and a stub loader', async (t) => {
  const kept = new Map(stored);
  t.after(() => {
    stored.clear();
    for (const [key, value] of kept) stored.set(key, value);
  });
  for (const [version, judging] of [
    ['7.16.1', false],
    ['7.17.0', true],
  ]) {
    stored.clear();
    const files = checking(installed(version));
    opfs(files);
    const { load, starts } = agents();
    assert.equal(await check(), false, version);
    await whileStarting(() => startChat({}, { vault: null, load, fresh: true }), {
      ms: 1000,
      locks: navigator.locks,
    });
    assert.equal(starts.length, 1, version);
    assert.equal(judges(), judging, version);
    assert.equal(stored.get('slicc-os.agent-schema'), '2', version);
  }
});

test("with Node's own Web Locks, a start that runs past its deadline keeps no worker once the lock goes, and seven starts again from a fresh lock and a fresh version read", async (t) => {
  const files = checking(installed(STARTS_FROM));
  opfs(files, true);
  files[RECEIPT] = OTHER_LOCK;
  const ms = 100;
  const next = (change) => {
    const seen = {};
    const holding = LOCKS.request(project.lock, async () => {
      seen.workers = made.map((worker) => worker.terminated);
      change();
    });
    return { seen, holding };
  };
  const tracked = (attempts, run) => () => {
    const attempt = run(attempts.length);
    attempts.push(attempt);
    return attempt;
  };
  const chat = (load) => startChat({}, { vault: null, load, fresh: true });
  t.beforeEach(() => {
    made.length = 0;
    files[AGENT] = installed(STARTS_FROM)[AGENT];
  });

  await t.test(
    "the agent's modules are still loading at the deadline: that attempt never makes a worker, and the retry reads the version another install left and refuses it",
    async () => {
      const gate = Promise.withResolvers();
      const loading = Promise.withResolvers();
      let loads = 0;
      const load = async (file) => {
        loads += 1;
        if (loads === 1) {
          loading.resolve();
          await gate.promise;
        }
        return agents().load(file);
      };
      const attempts = [];
      const running = whileStarting(
        tracked(attempts, () => chat(load)),
        { ms, locks: LOCKS }
      );
      await loading.promise;
      const other = next(() => {
        files[AGENT] = installed('8.4.1')[AGENT];
      });
      await assert.rejects(running, (error) => {
        assert.equal(error.plain, UNCHECKED('8.4.1'));
        return true;
      });
      await other.holding;
      gate.resolve();
      const [late, retry] = await Promise.allSettled(attempts);
      assert.equal(late.reason?.stale, true, String(late.reason));
      assert.equal(retry.reason?.plain, UNCHECKED('8.4.1'));
      assert.deepEqual([other.seen.workers, made.length, loads], [[], 0, 2]);
    }
  );

  await t.test(
    'startAgent waits past the deadline before it makes its worker: its late worker() is refused, and the retry starts one worker',
    async () => {
      const gate = Promise.withResolvers();
      const first = agents({ before: gate.promise });
      const second = agents();
      const attempts = [];
      const running = whileStarting(
        tracked(attempts, (tried) => chat(tried ? second.load : first.load)),
        { ms, locks: LOCKS }
      );
      await first.entered;
      const other = next(() => {
        files[AGENT] = installed('8.99.0')[AGENT];
      });
      const owner = await running;
      await other.holding;
      gate.resolve();
      const [late] = await Promise.allSettled(attempts);
      assert.equal(late.reason?.stale, true, String(late.reason));
      assert.deepEqual(other.seen.workers, []);
      assert.equal(owner.worker, made[0]);
      assert.deepEqual(
        made.map((worker) => worker.terminated),
        [false]
      );
    }
  );

  await t.test(
    'startAgent made its worker but returns after the deadline: that worker is terminated before the lock goes, the late return is released, and the retry starts a new one',
    async () => {
      const gate = Promise.withResolvers();
      const first = agents({ after: gate.promise });
      const second = agents();
      const attempts = [];
      const running = whileStarting(
        tracked(attempts, (tried) => chat(tried ? second.load : first.load)),
        { ms, locks: LOCKS }
      );
      await first.entered;
      const other = next(() => undefined);
      const owner = await running;
      await other.holding;
      assert.deepEqual(other.seen.workers, [true]);
      gate.resolve();
      const [late] = await Promise.allSettled(attempts);
      assert.equal(late.reason?.stale, true, String(late.reason));
      assert.deepEqual(first.released, [made[0]]);
      assert.equal(owner.worker, made[1]);
      assert.deepEqual(
        made.map((worker) => worker.terminated),
        [true, false]
      );
    }
  );

  await t.test(
    "the worker connects only after the deadline: the owner made before it is released before the lock goes, and the retry's owner is the one that resolves",
    async () => {
      const gate = Promise.withResolvers();
      const { load, released, entered } = agents({ failing: true });
      const attempts = [];
      const running = whileStarting(
        tracked(attempts, async (tried) => {
          const owner = await chat(load);
          if (!tried) await gate.promise;
          return owner;
        }),
        { ms, locks: LOCKS }
      );
      await entered;
      const other = next(() => undefined);
      const owner = await running;
      await other.holding;
      assert.deepEqual(other.seen.workers, [true]);
      gate.resolve();
      await Promise.allSettled(attempts);
      assert.deepEqual(released, [made[0]]);
      assert.equal(owner.worker, made[1]);
      assert.deepEqual(
        made.map((worker) => worker.terminated),
        [true, false]
      );
    }
  );

  await t.test(
    "Restart agent's start runs past its deadline while it imports the new agent: that attempt makes no worker and leaves the old agent to the retry, which releases it once and starts the new one",
    async () => {
      const gate = Promise.withResolvers();
      const loading = Promise.withResolvers();
      const { load: plain, starts } = agents();
      let loads = 0;
      const load = async (file) => {
        loads += 1;
        if (loads === 1) {
          loading.resolve();
          await gate.promise;
        }
        return plain(file);
      };
      const old = { releases: 0 };
      old.release = async () => {
        old.releases += 1;
      };
      const attempts = [];
      const running = whileStarting(
        tracked(attempts, () => restartChat({}, old, { vault: null, load })),
        { ms, locks: LOCKS }
      );
      await loading.promise;
      const other = next(() => undefined);
      const owner = await running;
      await other.holding;
      gate.resolve();
      const [late] = await Promise.allSettled(attempts);
      assert.equal(late.reason?.stale, true, String(late.reason));
      assert.equal(old.releases, 1);
      assert.deepEqual(other.seen.workers, []);
      assert.deepEqual([starts.length, owner.worker, made.length], [1, made[0], 1]);
      await assert.rejects(restartChat({}, old, { vault: null, load }), { message: UNLOCKED });
    }
  );

  await t.test(
    "Restart agent's first attempt is admitted and releases the old agent, then runs past its deadline, and the retry is refused: the old agent is stopped, so the refusal neither keeps it nor says it keeps running",
    async () => {
      const refusals = [
        {
          change: () => {
            files[AGENT] = installed('8.4.1')[AGENT];
          },
          wanted: [true, undefined, UNCHECKED('8.4.1')],
        },
        {
          change: () => {
            delete files[AGENT];
          },
          wanted: [undefined, true, undefined],
        },
      ];
      for (const { change, wanted } of refusals) {
        files[AGENT] = installed(STARTS_FROM)[AGENT];
        made.length = 0;
        const gate = Promise.withResolvers();
        const first = agents({ before: gate.promise });
        const old = { releases: 0, terminated: false };
        old.release = async () => {
          old.releases += 1;
          old.terminated = true;
        };
        const attempts = [];
        const running = whileStarting(
          tracked(attempts, () => restartChat({}, old, { vault: null, load: first.load })),
          { ms, locks: LOCKS }
        );
        await first.entered;
        const other = next(change);
        await assert.rejects(running, (error) => {
          assert.deepEqual([error.older, error.absent, error.plain], wanted);
          assert.equal(error.kept, undefined);
          assert.equal(String(error.plain ?? '').includes(KEEPS), false, error.plain);
          return true;
        });
        await other.holding;
        gate.resolve();
        const [late, retry] = await Promise.allSettled(attempts);
        assert.equal(late.reason?.stale, true, String(late.reason));
        assert.equal(retry.reason?.kept, undefined);
        assert.deepEqual([old.releases, old.terminated, first.starts.length], [1, true, 1]);
        assert.equal(judges(), false, 'a stopped agent still judged');
        assert.equal(made.length, 0);
      }
    }
  );

  await t.test(
    'every attempt runs past its deadline: the start fails after its tries with no worker left, and a start callback that throws frees the lock at once',
    async () => {
      const { load } = agents({ after: new Promise(() => {}) });
      const attached = new Set();
      const vault = {
        attach(worker) {
          attached.add(worker);
          return () => attached.delete(worker);
        },
      };
      await assert.rejects(
        whileStarting(() => startChat({}, { vault, load, fresh: true }), {
          ms,
          locks: LOCKS,
          tries: 2,
        }),
        { message: `the agent didn't connect within ${ms / 1000} s, 2 times` }
      );
      assert.deepEqual([...attached], [], 'a discarded worker stayed attached to the vault');
      assert.deepEqual(
        made.map((worker) => worker.terminated),
        [true, true]
      );
      const boom = new Error('boom');
      await assert.rejects(
        whileStarting(
          () => {
            throw boom;
          },
          { ms, locks: LOCKS }
        ),
        boom
      );
      assert.equal(
        await LOCKS.request(project.lock, { ifAvailable: true }, (lock) => lock !== null),
        true
      );
    }
  );
});
