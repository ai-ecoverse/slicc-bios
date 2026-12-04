import assert from 'node:assert/strict';
import { test } from 'node:test';
import { remoteAgent } from '../../src/seed/agent.js';
import { createExitRouter } from '../../src/seed/exits.js';
import { inventoryIdentity } from '../../src/seed/inventory.js';
import { answerLink, createLinks } from '../../src/seed/link.js';
import { createRemote } from '../../src/seed/remote.js';
import { FakePeer } from './fake-peer.mjs';

const timers = { setTimeout: () => 0, clearTimeout() {} };
const encoder = new TextEncoder();
const decoder = new TextDecoder();

function failure(code, message) {
  return Object.assign(new Error(`${code}: ${message}`), { code });
}

function storage() {
  const kept = new Map();
  return {
    getItem: (key) => kept.get(key) ?? null,
    setItem: (key, value) => kept.set(key, value),
  };
}

async function* replay(events) {
  for (const event of events) yield event;
}

function seven({ listing = true } = {}) {
  const cones = new Map([
    [
      'cone',
      { name: 'main', busy: true, transcript: ['main is working'], queue: ['next for main'] },
    ],
    ['cone-2', { name: 'research', busy: false, transcript: [], queue: [] }],
    ['cone-3', { name: 'locked', busy: false, transcript: [], queue: [], locked: true }],
    ['cone-4', { name: 'gone', busy: false, transcript: [], queue: [], gone: true }],
  ]);
  const ui = { active: 'cone' };
  const calls = [];
  const closed = [];
  const reach = (id) => {
    const cone = cones.get(id);
    if (!cone || cone.gone) throw failure('ENOENT', `There is no agent ${id}.`);
    if (cone.locked) throw failure('EACCES', 'this device may not reach locked');
    return cone;
  };
  const remoteControl = (_connection, options = {}) => {
    const target = () => options.agent?.() ?? 'cone';
    return {
      async prompt({ text, whenBusy }) {
        const id = target();
        const cone = reach(id);
        calls.push(['prompt', id, text, whenBusy]);
        if (cone.busy && whenBusy === 'reject') throw failure('EBUSY', `${cone.name} is busy`);
        const delivered = cone.busy ? 'follow-up' : 'run';
        if (cone.busy) cone.queue.push(text);
        else cone.transcript.push(text, `answer from ${cone.name}`);
        return {
          delivered,
          events: replay([
            { t: 'user', id: 'u1', text, delivered },
            { t: 'text', id: 'a1', delta: `answer from ${cone.name}` },
            { t: 'end', reason: 'stop' },
          ]),
        };
      },
      async watch({ busy }) {
        const id = target();
        const cone = reach(id);
        calls.push(['watch', id]);
        return { head: `${id}-head`, ...(busy ? { busy: cone.busy } : {}), events: replay([]) };
      },
      async abort() {
        const id = target();
        const cone = reach(id);
        calls.push(['abort', id]);
        return { aborted: cone.busy };
      },
      ...(listing
        ? {
            async cones() {
              calls.push(['cones']);
              return {
                shown: 'cone',
                cones: [...cones].map(([id, { name, busy, queue }]) => ({
                  id,
                  name,
                  status: busy ? 'running' : 'idle',
                  queued: queue.length,
                })),
              };
            },
          }
        : {}),
    };
  };
  const load = async () => ({
    connectAgent: async () => ({ close: () => closed.push('closed') }),
    remoteControl,
  });
  const owner = { port: async () => 'owner port' };
  const control = () => remoteAgent(owner, { load, cone: () => ui.active });
  return { cones, ui, calls, closed, control };
}

async function connect(remote) {
  const pagePeer = new FakePeer();
  const nodePeer = new FakePeer();
  pagePeer.pair(nodePeer);
  const key = 'remote-key';
  const links = createLinks({
    router: createExitRouter(),
    makePeer: () => pagePeer,
    timers,
    agent: {
      allowed: () => true,
      handle: (link, meta, s) => remote.handle(link, meta, s),
      identified: (link) => remote.identified(link),
    },
  });
  const node = answerLink({
    pc: nodePeer,
    send: async (message) => {
      await links.links.get(key)?.offer.receive(message);
    },
    hello: () => ({ name: 'node', mode: 'remote', caps: [] }),
    timers,
  });
  links.start({ key, mode: 'remote', send: (message) => void node.receive(message) });
  const session = await node.linked;
  await session.ready;
  await links.links.get(key).offer.session.ready;
  return {
    open: (meta) => session.open({ kind: 'agent', ...meta }),
    close: () => links.drop(key, 'done'),
  };
}

async function refusal(promise) {
  try {
    await promise;
  } catch (error) {
    return error.message === error.code ? error.code : `${error.code}: ${error.message}`;
  }
  assert.fail('the OPEN was answered');
}

async function lines(stream) {
  let text = '';
  for (let chunk = await stream.read(); chunk; chunk = await stream.read())
    text += decoder.decode(chunk);
  return text
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

async function setup(options) {
  const agent = seven(options);
  const identity = inventoryIdentity({ name: 'seven on test', storage: storage() });
  const { hash, instance } = await identity();
  const remote = createRemote({ control: agent.control, inventory: identity, now: () => 1000 });
  const link = await connect(remote);
  return { agent, hash, instance, link };
}

test('cones lists the live cones by opaque id and name, marks the one the tab shows, and reads nothing else', async () => {
  const { agent, hash, instance, link } = await setup();
  const stream = await link.open({ op: 'cones' });
  assert.deepEqual(stream.info, {
    v: 1,
    instance,
    shown: await hash('cone'),
    reportedAt: 1000,
    cones: [
      { id: await hash('cone'), name: 'main', status: 'running', queued: 1 },
      { id: await hash('cone-2'), name: 'research', status: 'idle', queued: 0 },
      { id: await hash('cone-3'), name: 'locked', status: 'idle', queued: 0 },
      { id: await hash('cone-4'), name: 'gone', status: 'idle', queued: 0 },
    ],
  });
  assert.deepEqual(await lines(stream), []);
  assert.deepEqual(agent.calls, [['cones']]);
  assert.equal(agent.ui.active, 'cone');
  assert.deepEqual(agent.cones.get('cone').transcript, ['main is working']);

  agent.ui.active = 'cone-2';
  assert.equal((await link.open({ op: 'cones' })).info.shown, await hash('cone-2'));
  agent.ui.active = 'scoop:helper';
  assert.equal((await link.open({ op: 'cones' })).info.shown, await hash('cone'));
  agent.cones.set('cone-5', {
    name: `\u001b[2J\u2028${'n'.repeat(200)}\n`,
    busy: false,
    transcript: [],
    queue: [],
  });
  const named = (await link.open({ op: 'cones' })).info.cones.at(-1);
  assert.deepEqual(named, {
    id: await hash('cone-5'),
    name: `[2J${'n'.repeat(125)}`,
    status: 'idle',
    queued: 0,
  });
  assert.deepEqual(agent.closed, ['closed', 'closed', 'closed', 'closed']);
  link.close();
});

test('a prompt with cone reaches only that cone, rejects only on its own busy state, and leaves the shown cone alone', async () => {
  const { agent, hash, link } = await setup();
  const research = await hash('cone-2');
  const stream = await link.open({
    op: 'prompt',
    text: 'look this up',
    whenBusy: 'reject',
    cone: research,
  });
  assert.deepEqual(stream.info, { delivered: 'run', cone: research });
  stream.closeWrite();
  assert.deepEqual(await lines(stream), [
    { t: 'user', id: 'u1', text: 'look this up', delivered: 'run' },
    { t: 'text', id: 'a1', delta: 'answer from research' },
    { t: 'end', reason: 'stop' },
  ]);
  assert.deepEqual(agent.calls, [['cones'], ['prompt', 'cone-2', 'look this up', 'reject']]);
  assert.deepEqual(agent.cones.get('cone-2').transcript, ['look this up', 'answer from research']);
  const main = agent.cones.get('cone');
  assert.deepEqual(main.transcript, ['main is working']);
  assert.deepEqual(main.queue, ['next for main']);
  assert.equal(main.busy, true);
  assert.equal(agent.ui.active, 'cone');

  assert.equal(
    await refusal(link.open({ op: 'prompt', text: 'untargeted', whenBusy: 'reject' })),
    'EBUSY: main is busy'
  );
  assert.deepEqual(main.queue, ['next for main']);
  link.close();
});

test('a long prompt with cone echoes the cone before its text, then says how it was delivered', async () => {
  const { agent, hash, link } = await setup();
  const research = await hash('cone-2');
  const text = 'a long prompt for research';
  const bytes = encoder.encode(text);
  const stream = await link.open({
    op: 'prompt',
    length: bytes.length,
    whenBusy: 'reject',
    cone: research,
  });
  assert.deepEqual(stream.info, { cone: research });
  assert.deepEqual(agent.calls, [['cones']]);
  await stream.write(bytes);
  stream.closeWrite();
  const answer = await lines(stream);
  assert.deepEqual(answer[0], { t: 'delivered', delivered: 'run' });
  assert.deepEqual(answer.at(-1), { t: 'end', reason: 'stop' });
  assert.deepEqual(agent.calls, [['cones'], ['prompt', 'cone-2', text, 'reject']]);
  assert.deepEqual(agent.cones.get('cone').queue, ['next for main']);
  link.close();
});

test('watch and abort with cone act on that cone and echo it', async () => {
  const { agent, hash, link } = await setup();
  const research = await hash('cone-2');
  const watch = await link.open({ op: 'watch', busy: true, cone: research });
  assert.deepEqual(watch.info, { head: 'cone-2-head', busy: false, cone: research });
  assert.deepEqual(await lines(watch), []);
  const abort = await link.open({ op: 'abort', cone: research });
  assert.deepEqual(abort.info, { aborted: false, cone: research });
  assert.deepEqual(await lines(abort), []);
  const main = await link.open({ op: 'abort' });
  assert.deepEqual(main.info, { aborted: true });
  assert.deepEqual(agent.calls, [
    ['cones'],
    ['watch', 'cone-2'],
    ['cones'],
    ['abort', 'cone-2'],
    ['abort', 'cone'],
  ]);
  link.close();
});

test('an unknown, gone or refused cone resets the stream and never falls back to the shown cone', async () => {
  const { agent, hash, link } = await setup();
  for (const op of ['prompt', 'watch', 'abort']) {
    const text = op === 'prompt' ? { text: 'hello', whenBusy: 'followUp' } : {};
    assert.equal(
      await refusal(link.open({ op, ...text, cone: 'AAAAAAAAAAAAAAAAAAAAAA' })),
      'ENOENT: no cone has that id'
    );
    assert.equal(
      await refusal(link.open({ op, ...text, cone: 'cone-2' })),
      'ENOENT: no cone has that id'
    );
    assert.equal(await refusal(link.open({ op, ...text, cone: 7 })), 'ENOENT: no cone has that id');
    assert.equal(
      await refusal(link.open({ op, ...text, cone: await hash('cone-4') })),
      'ENOENT: There is no agent cone-4.'
    );
    assert.equal(
      await refusal(link.open({ op, ...text, cone: await hash('cone-3') })),
      'EACCES: this device may not reach locked'
    );
  }
  assert.equal(
    await refusal(link.open({ op: 'inventory', cone: await hash('cone-2') })),
    'EINVAL: only prompt, watch and abort take a cone'
  );
  assert.deepEqual(
    agent.calls.filter(([op]) => op !== 'cones'),
    []
  );
  assert.deepEqual(agent.cones.get('cone').queue, ['next for main']);
  link.close();
});

test('an agent without the listing refuses cones and every targeted op, and no agent is not running', async () => {
  const { agent, hash, link } = await setup({ listing: false });
  const unsupported = "EOPNOTSUPP: this agent can't list or address its cones";
  assert.equal(await refusal(link.open({ op: 'cones' })), unsupported);
  for (const op of ['prompt', 'watch', 'abort']) {
    const text = op === 'prompt' ? { text: 'hello', whenBusy: 'followUp' } : {};
    assert.equal(
      await refusal(link.open({ op, ...text, cone: await hash('cone-2') })),
      unsupported
    );
  }
  assert.deepEqual(agent.calls, []);
  link.close();

  const none = await connect(createRemote({ control: async () => null }));
  assert.equal(await refusal(none.open({ op: 'cones' })), 'EOPNOTSUPP: the agent is not running');
  none.close();
});

test('cones drops entries it can not vouch for, and leaves out a shown cone it does not list', async () => {
  const identity = inventoryIdentity({ name: '', storage: storage() });
  const { hash, instance } = await identity();
  const remote = createRemote({
    control: async () => ({
      cones: async () => ({
        shown: 'cone-9',
        cones: [
          { id: 'cone', name: 42, status: 'idle', queued: -1 },
          { id: '', name: 'blank', status: 'idle', queued: 0 },
          { id: 'cone-2', name: 'odd', status: 'thinking', queued: 0 },
          null,
        ],
      }),
      close() {},
    }),
    inventory: identity,
    now: () => 5,
  });
  const link = await connect(remote);
  const stream = await link.open({ op: 'cones' });
  assert.deepEqual(stream.info, {
    v: 1,
    instance: { id: instance.id },
    shown: null,
    reportedAt: 5,
    cones: [{ id: await hash('cone'), name: '', status: 'idle', queued: 0 }],
  });
  link.close();
});
