import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';

const STUBS = {
  '@ai-ecoverse/slicc-spectrum/ui':
    'export const panelCommand = () => undefined; export const confirm = () => undefined; export const surfaces = {};',
  '@ai-ecoverse/slicc-spectrum/kernel': 'export const createKernelModel = () => ({});',
};
registerHooks({
  resolve(specifier, context, next) {
    if (!Object.hasOwn(STUBS, specifier)) return next(specifier, context);
    return {
      url: `data:text/javascript,${encodeURIComponent(STUBS[specifier])}`,
      shortCircuit: true,
    };
  },
});

const SENTENCE =
  "That SLICC runs another version of the agent, so this tab can't follow it. Update both SLICCs, then reload this page.";

async function followerModule() {
  const page = {
    location: new URL('http://127.0.0.1:9/os/follow.html'),
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    history: { state: null, replaceState() {} },
  };
  const kept = Object.keys(page).map((key) => [
    key,
    Object.getOwnPropertyDescriptor(globalThis, key),
  ]);
  for (const [key, value] of Object.entries(page))
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  try {
    return await import('../../src/seed/follower.js');
  } finally {
    for (const [key, descriptor] of kept) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
  }
}

function clock() {
  let at = 0;
  let next = 0;
  const queue = new Map();
  return {
    setTimeout(callback, ms = 0) {
      next += 1;
      queue.set(next, { at: at + ms, callback });
      return next;
    },
    clearTimeout: (id) => queue.delete(id),
    pending: () => queue.size,
    async advance(ms) {
      const end = at + ms;
      for (;;) {
        const [due] = [...queue]
          .filter(([, item]) => item.at <= end)
          .sort((a, b) => a[1].at - b[1].at);
        if (!due) break;
        queue.delete(due[0]);
        at = due[1].at;
        due[1].callback();
        await new Promise((resolve) => setImmediate(resolve));
      }
      at = end;
    },
  };
}

function followOf(first) {
  const listeners = new Set();
  let current = first;
  return {
    session: () => current,
    status: () => ({
      owner: 'SLICC on Mac',
      link: 'connected',
      access: { view: true, control: false, terminal: false },
    }),
    on(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    open: async () => ({}),
    emit() {
      for (const listener of [...listeners]) listener();
    },
    renew(next) {
      current = next;
      this.emit();
    },
  };
}

async function dialling(t, failure) {
  t.mock.method(console, 'warn', () => undefined);
  const { agentFollower, OTHER_VERSION, RETRY_MS, refusals } = await followerModule();
  const timers = clock();
  const follow = followOf({ id: 'first' });
  const dials = [];
  const shown = [];
  const refusal = refusals();
  const follower = agentFollower({
    follow,
    show() {},
    connect: async () => {
      dials.push(follow.session().id);
      throw failure();
    },
    notices: { show: (notice) => shown.push(notice.id), remove() {} },
    refusal,
    timers,
  });
  return { follower, follow, timers, dials, shown, refusal, OTHER_VERSION, RETRY_MS };
}

test('with a simulated EVERSION, the follower dials once per follow session: follow events and timers in that session dial no more, and a new session dials again', async (t) => {
  const { follower, follow, timers, dials, shown, refusal, OTHER_VERSION, RETRY_MS } =
    await dialling(t, () => Object.assign(new Error(SENTENCE), { code: 'EVERSION' }));
  await follower.sync();
  assert.deepEqual(dials, ['first']);
  assert.equal(refusal.text(), SENTENCE);
  assert.deepEqual(shown, [OTHER_VERSION]);
  assert.equal(timers.pending(), 0);
  for (let i = 0; i < 5; i += 1) {
    follow.emit();
    await follower.sync();
    await timers.advance(RETRY_MS * 3);
  }
  assert.deepEqual(dials, ['first']);
  assert.equal(refusal.text(), SENTENCE);
  follow.renew({ id: 'second' });
  await follower.sync();
  assert.deepEqual(dials, ['first', 'second']);
});

test('the same clock retries a failure that isn’t EVERSION after the retry delay, so the count above could have seen a redial', async (t) => {
  const { follower, timers, dials, refusal, RETRY_MS } = await dialling(
    t,
    () => new Error('the owner closed the link')
  );
  await follower.sync();
  assert.deepEqual(dials, ['first']);
  assert.equal(refusal.text(), null);
  assert.equal(timers.pending(), 1);
  await timers.advance(RETRY_MS);
  assert.deepEqual(dials, ['first', 'first']);
});
