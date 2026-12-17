import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import {
  ABSENT,
  atFloor,
  BELOW_FLOOR,
  precedence,
  project,
  STARTS_FROM,
  startable,
  startChat,
  UNLOCKED,
  whileStarting,
} from '../../src/seed/agent.js';
import { createVault, SCRUB_KEY } from '../../src/seed/vault.js';
import {
  AGENT,
  BELOW,
  CASES,
  check,
  checking,
  installed,
  LOCK,
  opfs,
  Port,
  RECEIPT,
  UNPARSED,
} from './scrub-boot-fixture.mjs';

const ORIGIN = 'https://vault.example.test';

function storage() {
  const kept = new Map();
  return {
    getItem: (key) => kept.get(key) ?? null,
    setItem: (key, value) => kept.set(key, String(value)),
    removeItem: (key) => kept.delete(key),
  };
}

async function bounded(promise, what, ms = 5000) {
  let timer;
  const late = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${what} didn't come in ${ms} ms`)), ms);
  });
  try {
    return await Promise.race([promise, late]);
  } finally {
    clearTimeout(timer);
  }
}

function boot(t, kept) {
  const listeners = [];
  const hellos = { page: Promise.withResolvers(), agent: [] };
  const frame = {
    dataset: {},
    style: {},
    setAttribute() {},
    remove() {},
    addEventListener(type, listener) {
      if (type === 'load') listeners.push(listener);
    },
    load: () => {
      for (const listener of listeners) listener();
    },
    contentWindow: {
      postMessage(message, origin, [port]) {
        assert.equal(origin, ORIGIN);
        if (message.role === 'page') hellos.page.resolve(port);
        else hellos.agent.push(port);
      },
    },
  };
  const document = {
    documentElement: { style: {} },
    body: { append() {} },
    createElement: () => frame,
  };
  const vault = createVault({
    origin: ORIGIN,
    document,
    storage: kept,
    media: null,
    timers: { setTimeout: () => 0, clearTimeout() {} },
  });
  t.after(() => vault.close());
  return { vault, frame, page: hellos.page.promise, agents: hellos.agent };
}

const welcome = (scrub) => ({ v: 1, op: 'welcome', status: { locked: false, scrub } });

const posted = (message) => ({
  keys: Object.keys(message).sort(),
  scrub: message.scrub ?? null,
  port: message.vault instanceof Port,
});

async function startsAt(files) {
  opfs(files);
  return startable();
}

for (const { name, cached } of CASES) {
  test(`${name}: until the vault welcomes, seven's first and only message to a new agent worker is { vault, scrub } with exactly the cached pair, and the live pair follows as { scrub } once the page port is welcomed`, async (t) => {
    const kept = storage();
    if (cached) {
      const first = boot(t, kept);
      first.frame.load();
      (await bounded(first.page, "boot 1's page hello")).postMessage(welcome(cached));
      assert.deepEqual(JSON.parse(kept.getItem(SCRUB_KEY)), cached);
      first.vault.close();
    }
    const second = boot(t, kept);
    const seen = [];
    second.vault.attach({ postMessage: (message) => seen.push(posted(message)) });
    assert.deepEqual(seen, []);
    second.frame.load();
    const page = await bounded(second.page, "boot 2's page hello");
    assert.equal(second.agents.length, 1);
    assert.deepEqual(seen, [{ keys: ['scrub', 'vault'], scrub: cached, port: true }]);
    assert.deepEqual(second.vault.scrub(), cached);
    assert.equal(second.vault.port.availability(), 'connecting');
    const live = { needed: true, version: (cached?.version ?? 0) + 1, ready: true };
    page.postMessage(welcome(live));
    assert.deepEqual(seen, [
      { keys: ['scrub', 'vault'], scrub: cached, port: true },
      { keys: ['scrub'], scrub: live, port: false },
    ]);
    assert.deepEqual(JSON.parse(kept.getItem(SCRUB_KEY)), live);
  });
}

test(`boot starts an installed agent only from slicc-agent ${STARTS_FROM} on, by SemVer precedence, so a returning user's agent from before the scrub hold isn't started before the update check installs the pinned one`, async () => {
  for (const version of [...BELOW, `${STARTS_FROM}-rc.1`, `${STARTS_FROM}-0`])
    assert.equal(await startsAt(installed(version)), false, `${version} started at boot`);
  for (const version of UNPARSED)
    assert.equal(
      await startsAt(installed(version)),
      false,
      `${JSON.stringify(version)} started at boot`
    );
  assert.equal(await startsAt({ [RECEIPT]: LOCK, [AGENT]: '{}' }), false);
  for (const version of [STARTS_FROM, `${STARTS_FROM}+build.1`, '8.99.0', '9.0.0-beta.1', '9.0.0'])
    assert.equal(await startsAt(installed(version)), true, `${version} didn't start at boot`);
  assert.equal(await startsAt({ [AGENT]: installed(STARTS_FROM)[AGENT] }), false);
  assert.equal(await startsAt({ [RECEIPT]: LOCK }), false);
});

test('the floor compares SemVer precedence: pre-releases sort below their release, by identifier, and build metadata never raises a version', () => {
  const ordered = [
    '1.0.0-alpha',
    '1.0.0-alpha.1',
    '1.0.0-alpha.beta',
    '1.0.0-beta',
    '1.0.0-beta.2',
    '1.0.0-beta.11',
    '1.0.0-rc.1',
    '1.0.0',
    '1.0.1',
    '1.1.0',
    '2.0.0',
    '10.0.0',
  ];
  for (const [at, lower] of ordered.entries())
    for (const higher of ordered.slice(at + 1)) {
      assert.equal(precedence(lower, higher), -1, `${lower} < ${higher}`);
      assert.equal(precedence(higher, lower), 1, `${higher} > ${lower}`);
    }
  assert.equal(precedence('8.4.2+build.1', '8.4.3'), -1);
  assert.equal(precedence('8.4.3+build.9', '8.4.3'), 0);
  assert.equal(precedence('8.4.3+a', '8.4.3+b'), 0);
  assert.equal(precedence('9007199254740993.0.0', '9007199254740992.0.0'), 1);
  for (const version of [...UNPARSED, null, undefined, 843])
    assert.equal(precedence(version, '8.4.3'), null, JSON.stringify(version));
  assert.equal(atFloor(`${STARTS_FROM}+build.1`), true);
  assert.equal(atFloor('8.4.2+build.1'), false);
});

test(`under the install lock, before this page's own agent install has run, startChat refuses an installed agent below ${STARTS_FROM} that changed after boot looked, without loading it; once that install has run, the agent it leaves (a rollback or deployment pin) starts`, async () => {
  const files = checking(installed(STARTS_FROM));
  const held = opfs(files);
  const loaded = [];
  const starts = [];
  const load = async (file) => {
    loaded.push(file);
    return {
      startAgent: async (options) => {
        starts.push(options.held);
        return {};
      },
      createAgentModel: () => ({}),
    };
  };
  const chatWith = () =>
    whileStarting(() => startChat({}, { vault: null, load, fresh: true }), {
      ms: 1000,
      locks: navigator.locks,
    });
  assert.equal(await startable(), true);
  files[AGENT] = installed('8.4.2')[AGENT];
  await assert.rejects(chatWith(), (error) => {
    assert.equal(error.older, true);
    assert.equal(error.plain, BELOW_FLOOR('8.4.2'));
    return true;
  });
  delete files[AGENT];
  await assert.rejects(chatWith(), (error) => {
    assert.deepEqual([error.message, error.absent, error.older], [ABSENT, true, undefined]);
    return true;
  });
  assert.deepEqual([loaded, starts], [[], []]);
  assert.deepEqual(held, [project.lock, project.lock]);
  files[AGENT] = installed(STARTS_FROM)[AGENT];
  await chatWith();
  assert.equal(starts.length, 1);
  files[AGENT] = installed('8.4.2')[AGENT];
  assert.equal(await check(), false);
  await chatWith();
  assert.equal(starts.length, 2);
  assert.deepEqual(held, Array(5).fill(project.lock));
  await assert.rejects(startChat({}, { vault: null, load }), { message: UNLOCKED });
  assert.equal(starts.length, 2);
});

test("the agent seven ships is at or above the oldest agent its boot starts, so the scrub hold's floor never holds back the pinned agent", async () => {
  const pinned = JSON.parse(
    await readFile(new URL('../../src/packages/agent/package.json', import.meta.url), 'utf8')
  ).dependencies['@ai-ecoverse/slicc-agent'];
  assert.equal(atFloor(pinned), true, `seven pins ${pinned}, below ${STARTS_FROM}`);
});
