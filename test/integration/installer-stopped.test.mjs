import assert from 'node:assert/strict';
import { test } from 'node:test';
import { askInstaller, Gone, STOPPED } from '../../src/seed/ask-installer.js';
import { alone, PACKAGES } from '../../src/seed/installer-locks.js';
import { STORING, stored } from '../../src/seed/lend.js';
import { installer } from '../../src/seed/update.js';
import { eventually } from './bios.mjs';
import { INSTALLER } from './installer-imports.mjs';
import { deploy, filesOf, pack, profile } from './installer-release-fixture.mjs';
import {
  endInstaller,
  holdAs,
  interrupts,
  loseInstaller,
  reset,
  storage,
  tab,
} from './lend-fixture.mjs';

const TIMEOUT = { timeout: 60000 };
const TWO = 'export default "version two";\n';
const v1 = await pack('stopped', '1.0.0', { 'index.js': 'export default "one";\n' });
const v2 = await pack('stopped', '2.0.0', { 'index.js': TWO });

async function installed() {
  const { ledger } = await profile();
  reset();
  assert.equal((await tab('packages', deploy(v1))).error, undefined);
  storage.stores.length = 0;
  return ledger;
}

async function whole(ledger, pkg) {
  assert.deepEqual(await filesOf(pkg), pkg.files);
  assert.equal((await ledger.source('node_modules/stopped')).integrity, pkg.entry.integrity);
}

const ALIVE = `slicc-installer-alive:${INSTALLER.pathname}:`;

const pendingLocks = async () => (await navigator.locks.query()).pending.map(({ name }) => name);

test(
  'when the installer stops in the middle of an update, every tab that waits for it asks again, and the update finishes once',
  TIMEOUT,
  async () => {
    const ledger = await installed();
    interrupts(TWO, () => endInstaller());
    const both = await Promise.all([1, 2].map(() => tab('packages', deploy(v2))));
    assert.deepEqual(
      both.map(({ error }) => error),
      [undefined, undefined]
    );
    assert.deepEqual(both.map(({ result }) => result.downloaded).sort(), [0, 1]);
    await whole(ledger, v2);
    assert.deepEqual(storage.streams, []);
  }
);

test(
  'when the installer that was started again stops too, the update ends with an error, and the next one finishes',
  TIMEOUT,
  async () => {
    const ledger = await installed();
    for (let run = 0; run < 2; run += 1) interrupts(TWO, () => endInstaller());
    assert.equal((await tab('packages', deploy(v2))).error, STOPPED);
    assert.equal((await tab('packages', deploy(v2))).error, undefined);
    await whole(ledger, v2);
  }
);

test(
  'an installer writes nothing while another tab still writes a file for one that stopped, but doesn’t wait for a tab whose installer runs',
  TIMEOUT,
  async () => {
    const ledger = await installed();
    const writing = Promise.withResolvers();
    const running = Promise.withResolvers();
    const hold = (name, until) => void navigator.locks.request(name, {}, () => until.promise);
    hold('life-of-a-running-one', running);
    hold(`${STORING}life-of-a-running-one`, running);
    hold(`${STORING}life-of-a-stopped-one`, writing);
    const updating = tab('packages', deploy(v2));
    await eventually(async () =>
      assert.ok((await pendingLocks()).includes(`${STORING}life-of-a-stopped-one`))
    );
    assert.deepEqual(storage.stores, []);
    writing.resolve();
    assert.equal((await updating).error, undefined);
    await whole(ledger, v2);
    assert.deepEqual((await tab('retire', { names: ['stopped'] })).result, { retired: [] });
    running.resolve();
  }
);

test(
  'an installer that lost its windows in the middle of an update but still runs and holds its locks stops when another window needs one, and both windows finish',
  TIMEOUT,
  async () => {
    const ledger = await installed();
    const half = Promise.withResolvers();
    interrupts(TWO, () => {
      loseInstaller();
      half.resolve();
    });
    const first = tab('packages', deploy(v2));
    await half.promise;
    const second = await tab('packages', deploy(v2));
    assert.equal(second.error, undefined);
    assert.equal((await first).error, undefined);
    await whole(ledger, v2);
    const { held } = await navigator.locks.query();
    assert.deepEqual(
      held.filter(({ name }) => name.startsWith(ALIVE)),
      [],
      'an installer that no window uses holds no lock'
    );
  }
);

test(
  'an installer that no longer runs but still holds its locks is waited for only a short time, and then loses them',
  TIMEOUT,
  async () => {
    const ledger = await installed();
    const life = await holdAs('frozen', `${ALIVE}frozen`);
    const packages = await holdAs('frozen', PACKAGES);
    const another = await holdAs('frozen', 'something-else');
    assert.equal((await tab('packages', deploy(v2))).error, undefined);
    assert.deepEqual(await Promise.all([life.lost, packages.lost]), ['taken away', 'taken away']);
    await whole(ledger, v2);
    another.release();
  }
);

test('an install that waits for another one ends with an error after its limit, and trying again takes over from an earlier installer, but never from an open window', async () => {
  const limit = 80;
  const ran = async () => 'ran';
  const old = await holdAs('an-older-installer', PACKAGES);
  const life = await holdAs('an-older-installer', 'slicc-installer-alive:another-name:1');
  const late = await alone(ran, { limit }).catch((error) => error);
  assert.equal(
    late.message,
    "An earlier install hasn't finished in 1 min. Try again to take over from it."
  );
  assert.equal(await alone(ran, { limit, past: late.holder }), 'ran');
  assert.deepEqual(await Promise.all([old.lost, life.lost]), ['taken away', 'taken away']);

  const tabLock = await holdAs('a-window', 'slicc-tab:other');
  const other = await holdAs('a-window', PACKAGES);
  for (const past of [null, 'a-window'])
    await assert.rejects(alone(ran, { limit, past }), {
      message: 'Another SLICC window has been installing for 1 min. Close it, then try again.',
      holder: null,
    });
  other.release();
  assert.equal(await alone(ran, { limit }), 'ran');
  tabLock.release();
});

test('an install that waits for another run of the same installer has no limit while that run makes progress', async () => {
  const other = await holdAs('this-installer', PACKAGES);
  let stuck = null;
  const waiting = alone(async () => 'ran', { limit: 40, mine: () => ({ stuck }) });
  const early = await Promise.race([
    waiting.catch(() => 'gave up'),
    new Promise((r) => setTimeout(r, 200, 'waits')),
  ]);
  assert.equal(early, 'waits');
  stuck = 'The install made no progress for 180 s. Try again.';
  await assert.rejects(waiting, { message: stuck });
  other.release();
});

test('an installer waits only for a limited time for a tab that still writes for one that stopped', async () => {
  const stuck = Promise.withResolvers();
  void navigator.locks.request(`${STORING}life-of-a-stuck-one`, {}, () => stuck.promise);
  await assert.rejects(stored(navigator.locks, 50), {
    message: 'another SLICC window is still writing a file of an install that stopped',
  });
  stuck.resolve();
});

function fakeInstaller(answer) {
  const { port1, port2 } = new MessageChannel();
  port2.onmessage = ({ data }) => answer(data, (reply) => port2.postMessage(reply));
  return { port: port1 };
}

test('an installer that takes longer than the time to answer isn’t given up while it runs; one that can’t be reached is, also if it still runs', async () => {
  const life = 'slow-installer';
  const over = Promise.withResolvers();
  void navigator.locks.request(life, {}, () => over.promise);
  const slow = askInstaller(
    () =>
      fakeInstaller(({ id, op }, reply) =>
        op === 'alive'
          ? reply({ id, result: life })
          : setTimeout(reply, 300, { id, result: 'finished' })
      ),
    { patience: 50 }
  );
  assert.equal(await slow('packages'), 'finished');
  const cut = slow('packages');
  over.resolve();
  await assert.rejects(cut, (error) => error instanceof Gone && error.message === STOPPED);

  const held = Promise.withResolvers();
  void navigator.locks.request('unheard-installer', {}, () => held.promise);
  let heard = true;
  const lost = askInstaller(
    () =>
      fakeInstaller(({ id, op }, reply) => {
        if (heard && op === 'alive') reply({ id, result: 'unheard-installer' });
        if (op === 'packages') heard = false;
      }),
    { patience: 50 }
  );
  await assert.rejects(lost('packages'), (error) => error instanceof Gone);
  held.resolve();

  const silent = askInstaller(() => fakeInstaller(() => {}), { patience: 50 });
  await assert.rejects(silent('packages'), {
    message: "the installer didn't answer within 0.05 s",
  });
});

test('an installer from an older version, which can’t say that it is alive, still does what it is asked', async () => {
  const older = askInstaller(() =>
    fakeInstaller(({ id, op }, reply) =>
      reply(
        op === 'packages'
          ? { id, result: 'finished' }
          : { id, error: 'ops[op] is not a function', name: 'TypeError' }
      )
    )
  );
  assert.equal(await older('packages'), 'finished');
  older.close();
});

test('an update that meets an installer that is stopping asks until a new one runs, and ends with the reason if none does', async () => {
  const why = 'the installer stopped: SLICC’s BIOS replaced it';
  let left = 2;
  const connect = () =>
    fakeInstaller(({ id, op }, reply) => {
      if (op === 'alive') left -= 1;
      if (left >= 0) return reply({ id, error: why, name: 'Error' });
      return reply({ id, result: { alive: null, hello: { born: 1 }, packages: 'finished' }[op] });
    });
  assert.equal(await installer('packages', {}, connect), 'finished');
  left = Number.POSITIVE_INFINITY;
  await assert.rejects(installer('packages', {}, connect), { message: why });
});
