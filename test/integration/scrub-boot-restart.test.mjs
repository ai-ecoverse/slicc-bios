import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  ABSENT,
  judges,
  KEEPS,
  marksRuns,
  NO_REPLACEMENT,
  namesGuests,
  restartChat,
  STARTS_FROM,
  startChat,
  UNCHECKED,
  UNVERSIONED,
  whileStarting,
} from '../../src/seed/agent.js';
import { OLDER } from '../../src/seed/durable.js';
import {
  AGENT,
  agents,
  check,
  checking,
  installed,
  LOCK,
  made,
  NINE,
  OTHER_LOCK,
  opfs,
  RECEIPT,
  stored,
  TEN,
} from './scrub-boot-fixture.mjs';

const PROFILE = '.slicc/agent-profile.json';

function freshRecord(t) {
  const kept = new Map(stored);
  stored.clear();
  t.after(() => {
    stored.clear();
    for (const [key, value] of kept) stored.set(key, value);
  });
}

test(`only a valid SemVer below ${STARTS_FROM} can be the rollback an update check left: after the check, a missing version is no agent at all, which starts nothing and fails nothing, and a malformed one is refused with its own reason, even when it is the one the check recorded`, async () => {
  const { load, starts } = agents();
  const chatWith = () =>
    whileStarting(() => startChat({}, { vault: null, load, fresh: true }), {
      ms: 1000,
      locks: navigator.locks,
    });
  for (const [manifest, plain] of [
    [{}, null],
    [{ version: null }, null],
    [{ version: 842 }, UNVERSIONED(842)],
    [{ version: 'v8.4.2' }, UNVERSIONED('v8.4.2')],
    [{ version: '8.4.2.1' }, UNVERSIONED('8.4.2.1')],
    [{ version: '' }, UNVERSIONED('')],
  ]) {
    const files = checking({
      [RECEIPT]: LOCK,
      [AGENT]: JSON.stringify({ name: '@ai-ecoverse/slicc-agent', ...manifest }),
    });
    opfs(files);
    assert.equal(await check(), false);
    await assert.rejects(chatWith(), (error) => {
      const seen = plain
        ? [error.plain, error.older, error.absent]
        : [error.message, error.older, error.absent];
      assert.deepEqual(
        seen,
        plain ? [plain, true, undefined] : [ABSENT, undefined, true],
        JSON.stringify(manifest)
      );
      return true;
    });
  }
  assert.equal(starts.length, 0);
  assert.equal(
    UNVERSIONED(''),
    `The installed agent's version "" isn't one SLICC can check against ${STARTS_FROM}, so SLICC didn't start it.`
  );
});

test('Restart agent admits the replacement before it imports anything: a refused replacement loads no module and leaves the running agent running and judging, and an admitted one imports, releases the old agent once and starts', async () => {
  const files = checking(installed('8.99.0'));
  opfs(files);
  files[RECEIPT] = OTHER_LOCK;
  made.length = 0;
  const loaded = [];
  const { load: plain, starts } = agents();
  const load = async (file) => {
    loaded.push(file);
    return plain(file);
  };
  const running = await whileStarting(() => startChat({}, { vault: null, load, fresh: true }), {
    ms: 1000,
    locks: navigator.locks,
  });
  assert.equal(judges(), true);
  loaded.length = 0;
  starts.length = 0;
  made.length = 0;
  let releases = 0;
  const release = running.release;
  running.release = async () => {
    releases += 1;
    await release();
  };
  const restart = () =>
    whileStarting(() => restartChat({}, running, { vault: null, load }), {
      ms: 1000,
      locks: navigator.locks,
    });
  files[AGENT] = installed('8.4.1')[AGENT];
  await assert.rejects(restart(), (error) => {
    assert.deepEqual([error.plain, error.kept], [`${UNCHECKED('8.4.1')} ${KEEPS}`, true]);
    return true;
  });
  delete files[AGENT];
  await assert.rejects(restart(), (error) => {
    assert.deepEqual(
      [error.absent, error.kept, error.plain],
      [true, true, `${NO_REPLACEMENT} ${KEEPS}`]
    );
    return true;
  });
  assert.deepEqual([loaded, releases, starts.length, made.length], [[], 0, 0, 0]);
  assert.equal(judges(), true, 'a refused restart stopped the running agent judging');
  files[AGENT] = installed('8.99.0')[AGENT];
  await restart();
  assert.equal(loaded.length > 0, true);
  assert.deepEqual([releases, starts.length, made.length], [1, 1, 1]);
  assert.equal(judges(), true);
});

test('an agent takes a guest’s sudo from the release that names guests, and its runs carry a mark from the release that sets one', async (t) => {
  freshRecord(t);
  for (const [version, takes, marks] of [
    ['10.6.2', false, false],
    ['10.6.3', true, false],
    ['10.6.5', true, false],
    ['10.6.6', true, true],
  ]) {
    const { load } = agents();
    opfs(checking(installed(version)));
    const running = await whileStarting(() => startChat({}, { vault: null, load, fresh: true }), {
      ms: 1000,
      locks: navigator.locks,
    });
    assert.deepEqual([judges(), namesGuests(), marksRuns()], [true, takes, marks], version);
    await running.release();
  }
});

test('startChat refuses an installed 9.x before it loads anything on the marker 10.0.0 writes, schema 3 with profile 1, leaving marker and record as they were, and starts it on a valid schema 3 marker without the field, as 9.0.0 writes it', async (t) => {
  freshRecord(t);
  const files = { ...checking(installed('9.0.0')), [PROFILE]: TEN };
  opfs(files);
  stored.set('slicc-os.agent-schema', '3');
  stored.set('slicc-os.agent-schema-by', JSON.stringify({ schema: 3, agent: '10.0.0' }));
  const record = new Map(stored);
  const loaded = [];
  const { load: plain, starts } = agents();
  const load = async (file) => {
    loaded.push(file);
    return plain(file);
  };
  const chatWith = () =>
    whileStarting(() => startChat({}, { vault: null, load, fresh: true }), {
      ms: 1000,
      locks: navigator.locks,
    });
  await assert.rejects(chatWith(), (error) => {
    assert.deepEqual([error.plain, error.older], [OLDER, true]);
    assert.equal(error.message, 'agent 9.0.0 is older than this profile');
    return true;
  });
  assert.deepEqual([loaded, starts.length], [[], 0]);
  assert.equal(files[PROFILE], TEN);
  assert.deepEqual(stored, record);
  stored.clear();
  files[PROFILE] = NINE;
  await chatWith();
  assert.deepEqual([loaded.length > 0, starts.length], [true, 1]);
  assert.equal(files[PROFILE], NINE);
  assert.equal(stored.get('slicc-os.agent-schema'), '3');
});

test('Restart agent onto a 9.x on a marker with profile 1 is refused before it imports anything, and the running 10.0.0 keeps its worker, keeps judging and is never released', async (t) => {
  freshRecord(t);
  const files = { ...checking(installed('10.0.0')), [PROFILE]: TEN };
  opfs(files);
  files[RECEIPT] = OTHER_LOCK;
  made.length = 0;
  const loaded = [];
  const { load: plain, starts } = agents();
  const load = async (file) => {
    loaded.push(file);
    return plain(file);
  };
  const running = await whileStarting(() => startChat({}, { vault: null, load, fresh: true }), {
    ms: 1000,
    locks: navigator.locks,
  });
  assert.equal(judges(), true);
  const [worker] = made;
  assert.equal(made.length, 1);
  loaded.length = 0;
  starts.length = 0;
  let releases = 0;
  const release = running.release;
  running.release = async () => {
    releases += 1;
    await release();
  };
  files[AGENT] = installed('9.0.0')[AGENT];
  await assert.rejects(
    whileStarting(() => restartChat({}, running, { vault: null, load }), {
      ms: 1000,
      locks: navigator.locks,
    }),
    (error) => {
      assert.deepEqual([error.plain, error.kept], [`${OLDER} ${KEEPS}`, true]);
      return true;
    }
  );
  assert.deepEqual([loaded, releases, starts.length, made.length], [[], 0, 0, 1]);
  assert.equal(worker.terminated, false, 'the refused restart stopped the running worker');
  assert.equal(judges(), true, 'a refused restart stopped the running agent judging');
  assert.equal(files[PROFILE], TEN);
});
