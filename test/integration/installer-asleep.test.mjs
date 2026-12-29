import assert from 'node:assert/strict';
import { mock, test } from 'node:test';
import { INSTALL_WAIT_MS, STUCK_MS } from '../../src/seed/limits.js';

let clock = Date.now();
mock.timers.enable({ apis: ['setInterval', 'setTimeout'] });
mock.method(Date, 'now', () => clock);

const { deploy, filesOf, ask, pack, profile } = await import('./installer-release-fixture.mjs');
const { holdAs, interrupts, reset } = await import('./lend-fixture.mjs');
const { update } = await import('../../src/seed/update.js');

const TIMEOUT = { timeout: 60000 };
const TWO = 'export default "version two";\n';
const v1 = await pack('asleep', '1.0.0', { 'index.js': 'export default "one";\n' });
const v2 = await pack('asleep', '2.0.0', { 'index.js': TWO });

const served = globalThis.fetch;
const cors = (body) => Object.defineProperty(new Response(body), 'type', { value: 'cors' });
let slow = null;

globalThis.fetch = async (input, init) => {
  const url = String(input);
  if (slow && url.endsWith('.tgz')) return slow(url);
  return url.startsWith('https://fixture.invalid/') ? served(input, init) : cors('');
};

const turn = () => new Promise(setImmediate);

async function passes(ms) {
  for (let passed = 0; passed < ms; passed += 1000) {
    clock += 1000;
    mock.timers.tick(1000);
    for (let turns = 0; turns < 5; turns += 1) await turn();
  }
}

function sleeps(hours) {
  clock += hours * 60 * 60 * 1000;
}

async function installed() {
  await profile();
  reset();
  slow = null;
  assert.equal((await ask('packages', deploy(v1))).error, undefined);
}

async function inTheMiddle() {
  const half = Promise.withResolvers();
  const goOn = Promise.withResolvers();
  interrupts(TWO, () => {
    half.resolve();
    return goOn.promise;
  });
  const updating = ask('packages', deploy(v2));
  await half.promise;
  return { updating, goOn: goOn.resolve };
}

async function quiet() {
  const { busy } = (await ask('hello', {})).result;
  return busy.find(({ op }) => op === 'packages').quiet;
}

test(
  'an install goes on after the computer slept for eight hours, and a page that starts then doesn’t take it for stuck',
  TIMEOUT,
  async () => {
    await installed();
    const { updating, goOn } = await inTheMiddle();
    await passes(60000);
    sleeps(8);
    assert.ok((await quiet()) < STUCK_MS, `quiet for ${await quiet()} ms right after waking`);
    await passes(30000);
    assert.ok((await quiet()) < STUCK_MS, `quiet for ${await quiet()} ms`);
    goOn();
    assert.equal((await updating).error, undefined);
    assert.deepEqual(await filesOf(v2), v2.files);
  }
);

test(
  'an install that makes no progress still counts as stuck, and ends with an error, once that lasted while the computer was awake',
  TIMEOUT,
  async () => {
    await installed();
    const { updating, goOn } = await inTheMiddle();
    sleeps(8);
    await passes(STUCK_MS);
    assert.ok((await quiet()) >= STUCK_MS, `quiet for only ${await quiet()} ms`);
    await passes(STUCK_MS);
    assert.match(
      (await updating).error,
      /^The install made no progress for 1[89]\d s\. Try again\.$/
    );
    goOn();
  }
);

test(
  'an install that waits for another one doesn’t count the time the computer slept, and still ends after its limit',
  TIMEOUT,
  async () => {
    await installed();
    const first = await holdAs('an-older-installer', 'slicc-packages');
    const waiting = ask('packages', deploy(v2));
    await passes(INSTALL_WAIT_MS / 2);
    sleeps(8);
    await passes(INSTALL_WAIT_MS / 4);
    first.release();
    assert.equal((await waiting).error, undefined);

    const second = await holdAs('an-older-installer', 'slicc-packages');
    const late = ask('packages', deploy(v1));
    sleeps(8);
    await passes(INSTALL_WAIT_MS + 60000);
    assert.equal(
      (await late).error,
      "An earlier install hasn't finished in 10 min. Try again to take over from it."
    );
    second.release();
  }
);

test(
  'a download that was quiet for less than its limit before and after the computer slept isn’t fetched again',
  TIMEOUT,
  async () => {
    await installed();
    const other = await pack('other', '1.0.0', { 'index.js': 'export default "other";\n' });
    const streams = new Map();
    const fetches = [];
    slow = async (url) => {
      fetches.push(url);
      return cors(new ReadableStream({ start: (stream) => void streams.set(url, stream) }));
    };
    const updating = ask('packages', deploy(v2, other));
    const send = async ({ entry: { resolved } }, from, to) => {
      const bytes = new Uint8Array(await (await served(resolved)).arrayBuffer());
      streams.get(resolved).enqueue(bytes.subarray(from, to));
    };
    await passes(20000);
    await send(other, 0, 50);
    await passes(5000);
    sleeps(8);
    await passes(10000);
    for (const pkg of [v2, other]) {
      await send(pkg, pkg === other ? 50 : 0);
      streams.get(pkg.entry.resolved).close();
    }
    assert.equal((await updating).error, undefined);
    assert.deepEqual(fetches.sort(), [other.entry.resolved, v2.entry.resolved].sort());
    for (const pkg of [v2, other]) assert.deepEqual(await filesOf(pkg), pkg.files);
  }
);

const silent = () => {};
const outdated = (port, { id }) =>
  port.postMessage({ id, error: 'ops[op] is not a function', name: 'TypeError' });

function replaceInstaller(answer) {
  const { SharedWorker } = globalThis;
  globalThis.SharedWorker = class {
    constructor() {
      const { port1, port2 } = new MessageChannel();
      port2.onmessage = ({ data }) => answer(port2, data);
      this.port = port1;
    }
  };
  return () => {
    globalThis.SharedWorker = SharedWorker;
  };
}

for (const [what, answer] of [
  ['can’t be reached', silent],
  ['is from before it could say that it runs', outdated],
])
  test(
    `an update whose installer ${what} still waits for the install before it, and ends after its limit`,
    TIMEOUT,
    async (t) => {
      await installed();
      const from = new URL('./', deploy(v1).from).href;
      const first = await holdAs('an-older-installer', 'slicc-packages');
      const restore = replaceInstaller(answer);
      t.after(restore);
      const results = [];
      const follow = (updating) =>
        updating.then(
          (found) => results.push({ found }),
          ({ message }) => results.push({ message })
        );
      const waiting = follow(update(null, { from }));
      await passes(120000);
      assert.deepEqual(results, [], 'the update waits');
      first.release();
      await waiting;
      assert.deepEqual(results.splice(0), [{ found: null }]);

      const second = await holdAs('an-older-installer', 'slicc-packages');
      follow(update(null, { from }));
      await passes(INSTALL_WAIT_MS + 120000);
      assert.deepEqual(results, [
        {
          message: "An earlier install hasn't finished in 10 min. Try again to take over from it.",
        },
      ]);
      restore();
      assert.equal(await update(null, { from }), null, 'trying again takes over');
      assert.equal(await second.lost, 'taken away');
    }
  );
