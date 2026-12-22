import assert from 'node:assert/strict';
import { attachKernel, createNodeKernel } from '@ai-ecoverse/slicc-kernel/node';
import { createSession } from '../../src/seed/link.js';
import { createNotices } from '../../src/seed/notices.js';
import { createSeats, SEATS_KEY } from '../../src/seed/seats.js';
import { sudoRules } from '../../src/seed/sudo-rules.js';
import { agentTag } from '../../src/seed/tags.js';
import { manual, memory } from './access-subscribers-fixture.mjs';
import { eventually } from './bios.mjs';
import { bounded, guestJoin, storage, tray } from './full-storage-security-fixture.mjs';

const PROGRAMS = {
  hello: `export default async function (ctx) { await ctx.write(1, 'hello\\n'); return 0; }`,
  thrice: `export default async function (ctx) {
  for (let i = 0; i < 3; i += 1) await ctx.sudo(['hello']);
  return 0;
}`,
  between: `export default async function (ctx) {
  for (;;) {
    await ctx.sudo(['hello']);
    await ctx.write(1, 'ready\\n');
    if (!(await ctx.read(0)).length) return 0;
  }
}`,
};
export const NOBODY = { [SEATS_KEY]: '{"seats":{}}' };
export const seated = (...cones) => ({
  [SEATS_KEY]: JSON.stringify({
    seats: Object.fromEntries(
      cones.map((cone, i) => [`seat-${i}`, { cone, until: null, reviewed: true }])
    ),
  }),
});
export const seat = (id, agentId, fields = {}) => ({
  id,
  agentId,
  label: 'Anna',
  expiresAt: null,
  gates: { messages: 'user', tools: 'user' },
  alwaysTools: [],
  ...fields,
});
export const OPEN = { port: 'ready', needed: true, locked: 'no' };
export const LOCKED = { ...OPEN, locked: 'passkey' };

function state(value) {
  const listeners = new Set();
  return {
    get value() {
      return value;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    set(next) {
      value = next;
      for (const listener of [...listeners]) listener(next);
    },
  };
}

export const called = (names) => ({
  active: 'cone',
  agents: Object.entries(names).map(([id, name]) => ({ id, name, kind: 'cone' })),
});

export function agent(list = [], vault = OPEN, names = {}) {
  const ended = Promise.withResolvers();
  return {
    guests: state(list),
    vault: state(vault),
    agents: state(called(names)),
    closed: ended.promise,
    end: ended.resolve,
  };
}

export async function machine(t) {
  const warned = { expect: false };
  let approve;
  const kernel = await createNodeKernel({
    users: 'enforce',
    approve: (...args) => approve(...args),
  });
  t.after(() => {
    warned.expect = true;
    return kernel.terminate();
  });
  for (const name of ['cone', 'cone-2']) await kernel.users.add({ name, groups: ['sudo'] });
  const commands = Object.fromEntries(
    Object.keys(PROGRAMS).map((name) => [name, { abi: 'js', module: `${name}.mjs` }])
  );
  await kernel.writeFile(
    '/node_modules/probe/package.json',
    JSON.stringify({ slicc: { commands } })
  );
  for (const [name, source] of Object.entries(PROGRAMS))
    await kernel.writeFile(`/node_modules/probe/${name}.mjs`, source);
  const root = await attachKernel(await kernel.connect());
  const as = (user) => (user === 'root' ? {} : { tag: agentTag(`cone:${user}`) });
  const run = (argv, user = 'root') => kernel.run(argv, { cwd: '/', user, ...as(user) });
  const rules = sudoRules({ kernel: () => kernel, attach: attachKernel });
  const asked = [];
  let pages = 0;
  const page = async (storage, answer = 'always', { sudo, using = rules } = {}) => {
    pages += 1;
    const turn = pages;
    const timers = manual();
    const notices = createNotices({ storage: memory() });
    const prompts = [];
    const answers = [];
    const ask = async (prompt) => {
      prompts.push(prompt);
      return (await answers.shift()) === true;
    };
    const hold = () => {
      const { promise, resolve } = Promise.withResolvers();
      answers.push(promise);
      return resolve;
    };
    const seats = createSeats({
      storage,
      rules: { ...using, watch: (changed) => using.watch(() => turn === pages && changed()) },
      notices,
      ask,
      timers,
      warn: (message) => assert.ok(warned.expect, message),
    });
    approve = seats.asking(
      sudo ??
        (async (req) => {
          asked.push(req);
          return answer;
        })
    );
    await seats.start();
    const notice = (id) => notices.list().find((each) => each.id.startsWith(`${id}:`)) ?? null;
    return { seats, notices, notice, timers, prompts, answers, ask, hold };
  };
  const agentOf = async (cone) =>
    attachKernel(await kernel.connect({ user: cone, tag: agentTag(`cone:${cone}`) }));
  const asks = async (user, argv = ['sudo', 'hello']) => {
    asked.length = 0;
    const { status, stderr } = await run(argv, user);
    assert.equal(status, 0, stderr);
    return asked.length;
  };
  const text = (path) => root.fs.readText(path).catch(() => null);
  const gone = (path) => {
    let seen = 'nothing yet';
    return eventually(() => {
      void text(path).then((found) => {
        seen = found;
      });
      assert.equal(seen, null, `${path} still has: ${seen}`);
    });
  };
  return { kernel, root, rules, run, page, asked, asks, text, gone, warned, agentOf };
}

export const checked = async ({ run }) => {
  const { status, stderr } = await run(['visudo', '-c']);
  assert.equal(status, 0, stderr);
};

function channelPair() {
  const ends = [0, 1].map(() =>
    Object.assign(new EventTarget(), { readyState: 'connecting', binaryType: '' })
  );
  for (const [i, end] of ends.entries()) {
    end.send = (data) =>
      queueMicrotask(() => ends[1 - i].dispatchEvent(new MessageEvent('message', { data })));
    end.close = () => {
      for (const each of ends.filter(({ readyState }) => readyState !== 'closed')) {
        each.readyState = 'closed';
        queueMicrotask(() => each.dispatchEvent(new Event('close')));
      }
    };
  }
  const open = () => {
    for (const end of ends) {
      end.readyState = 'open';
      end.dispatchEvent(new Event('open'));
    }
  };
  return { near: ends[0], far: ends[1], open };
}

export async function leading(page, minting = async () => undefined) {
  const pairs = [];
  const served = [];
  const makePeer = () => ({
    localDescription: null,
    createDataChannel: () => pairs[pairs.push(channelPair()) - 1].near,
    addEventListener() {},
    createOffer: async () => ({ type: 'offer', sdp: 'v=0' }),
    async setLocalDescription(description) {
      this.localDescription = description;
    },
    close() {},
  });
  const leader = tray(storage(), {
    makePeer,
    admitGuest: page.seats.admit,
    onGuest: async (given, stream) => {
      served.push(given.id);
      stream.accepted({});
      await stream.settled;
    },
  });
  const socket = await leader.lead();
  const { guests } = leader.tray;
  const hub = page.seats.hub({
    ...guests,
    async mint(draft) {
      await minting();
      return guests.mint(draft);
    },
  });
  let joined = 0;
  const join = (id) => {
    joined += 1;
    socket.deliver(guestJoin(`guest-${joined}`, id));
    const { far, open } = pairs.at(-1);
    const session = createSession({
      control: far,
      createChannel: assert.fail,
      hello: () => ({ caps: [] }),
      role: 'node',
    });
    open();
    return {
      closed: () => session.closed(),
      chat: () =>
        bounded(session.open({ kind: 'pi' }, { shared: true }), 'an answer to the guest').then(
          () => 'open',
          ({ code }) => code
        ),
    };
  };
  return { hub, join, leader, served };
}
