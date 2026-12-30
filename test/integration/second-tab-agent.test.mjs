import assert from 'node:assert/strict';
import { test } from 'node:test';
import { bridgeAgent, deliverWebhook, remoteAgent } from '../../src/seed/agent.js';
import { createFollowers } from '../../src/seed/followers.js';
import { createRemote } from '../../src/seed/remote.js';
import { createSwitchboard, SWITCHBOARD_LOCK } from '../../src/seed/switchboard.js';
import { createTabs, giving, joinSwitchboard } from '../../src/seed/tabs.js';
import { eventually } from './bios.mjs';
import { bounded, present, storage } from './full-storage-security-fixture.mjs';

const STOPPED = 'the agent worker stopped unexpectedly';
const VERSIONS = { agent: '10.18.0' };
const stopped = {
  port: async () => {
    throw new Error(STOPPED);
  },
};

void navigator.locks.request(SWITCHBOARD_LOCK, () => new Promise(() => {}));

async function world(t) {
  const ports = [];
  t.after(() => {
    for (const port of ports) port.close();
  });
  const channel = () => {
    const { port1, port2 } = new MessageChannel();
    ports.push(port1, port2);
    return [port1, port2];
  };
  const board = createSwitchboard({ every: () => 0 });
  const join = (id) =>
    joinSwitchboard({
      id: `${id} ${crypto.randomUUID()}`,
      retry: 0,
      open: () => {
        const [near, far] = channel();
        board.connect(far);
        return near;
      },
    });
  const given = { kernels: 0, owner: stopped };
  const give = giving({
    kernel: () => {
      given.kernels += 1;
      return channel()[0];
    },
    agent: () => given.owner?.port() ?? null,
    os: () => channel()[0],
  });
  const first = await join('first');
  const announce = (run) => first.own(give, { ...VERSIONS, run });
  announce(1);
  return { announce, channel, given, second: await join('second') };
}

test('a second tab gets its kernel port, once, and no agent port when the agent has stopped', async (t) => {
  const { given, second } = await world(t);
  const asked = second.ports(['kernel', 'agent', 'os']);
  const { kernel, agent, os } = await bounded(asked, 'the ports of the second tab');
  assert.ok(kernel && os);
  assert.equal(agent, null);
  assert.equal(given.kernels, 1);
  const only = await bounded(second.ports(['kernel']), 'the kernel port alone');
  assert.ok(only.kernel);
  assert.deepEqual([only.agent, only.os], [null, null]);
});

test('a second tab opens without the agent when the agent has stopped, and shows it once it runs again', async (t) => {
  const { announce, channel, given, second } = await world(t);
  const none = { name: 'no agent' };
  const runs = { name: 'the agent' };
  const app = {};
  const tabs = createTabs({ tell: null });
  const presentation = present({
    app,
    board: second,
    tabs,
    base: () => ({ agent: none, notices: {} }),
    versions: VERSIONS,
    chat: async () => ({
      connectAgent: async () => ({ close: async () => undefined }),
      createAgentModel: () => ({ agent: runs }),
    }),
    storage: storage(),
    disk: async () => null,
  });
  const attached = presentation.next();
  void presentation.attach();
  assert.equal(await bounded(attached, 'the second tab'), false);
  assert.deepEqual([app.model.agent, tabs.state().role], [none, 'follower']);

  given.owner = { port: async () => channel()[0] };
  announce(2);
  await eventually(() => assert.equal(app.model.agent, runs));
  assert.equal(tabs.state().role, 'follower');
});

test('a second tab that is open while the agent says why it can’t start keeps showing the tab running SLICC, without the agent, and shows the agent once a newer one runs', async (t) => {
  const { announce, channel, given, second } = await world(t);
  given.owner = { port: async () => channel()[0] };
  const runs = { name: 'the agent' };
  let why = Object.assign(new Error('Reload the page to try again.'), { code: 'ESTART' });
  const app = {};
  const tabs = createTabs({ tell: null });
  const presentation = present({
    app,
    board: second,
    tabs,
    base: (os) => ({ agent: { os }, notices: {} }),
    versions: VERSIONS,
    chat: async () => ({
      connectAgent: async () => {
        if (why) throw why;
        return { close: async () => undefined };
      },
      createAgentModel: () => ({ agent: runs }),
    }),
    storage: storage(),
    disk: async () => null,
  });
  const attached = presentation.next();
  void presentation.attach();
  await assert.rejects(bounded(attached, 'the second tab'), why);
  assert.ok(app.model.agent.os, 'the second tab hears the tab running SLICC');
  assert.equal(tabs.state().role, 'follower');

  why = null;
  announce(2);
  await eventually(() => assert.equal(app.model.agent, runs));
});

test('a second tab whose agent is replaced while it connects closes that connection and shows the new agent', async (t) => {
  const { announce, channel, given, second } = await world(t);
  given.owner = { port: async () => channel()[0] };
  const connecting = [];
  const closed = [];
  const app = {};
  const presentation = present({
    app,
    board: second,
    tabs: createTabs({ tell: null }),
    base: () => ({ agent: {}, notices: {} }),
    versions: VERSIONS,
    chat: async () => ({
      connectAgent: () => {
        const { promise, resolve } = Promise.withResolvers();
        const name = `agent ${connecting.length + 1}`;
        connecting.push(() => resolve({ name, close: async () => void closed.push(name) }));
        return promise;
      },
      createAgentModel: ({ name }) => ({ agent: { name } }),
    }),
    storage: storage(),
    disk: async () => null,
  });
  void presentation.attach();
  await eventually(() => assert.equal(connecting.length, 1));
  announce(2);
  await eventually(() => assert.equal(connecting.length, 2));
  connecting[0]();
  await eventually(() => assert.deepEqual(closed, ['agent 1']));
  assert.equal(app.model, undefined);
  connecting[1]();
  await eventually(() => assert.equal(app.model?.agent.name, 'agent 2'));
  assert.deepEqual(closed, ['agent 1']);
});

test('a linked device, a follower and a webhook hear that the agent has stopped, and no stream is left open', async () => {
  const load = async () => ({
    connectAgent: assert.fail,
    remoteControl: assert.fail,
    bridgePort: assert.fail,
  });
  const streams = async (handle) => {
    const said = [];
    await handle({
      accepted: () => said.push('accepted'),
      reset: (why) => said.push(why),
    });
    return said;
  };
  const link = { id: 'device', key: 'link' };
  const remote = createRemote({ control: () => remoteAgent(stopped, { load }) });
  const followers = createFollowers({
    tray: { access: () => ({ view: true }), on() {} },
    serve: { pi: (_link, _meta, stream) => bridgeAgent(stopped, stream, { load }) },
  });
  assert.deepEqual(await streams((stream) => remote.handle(link, { op: 'prompt' }, stream)), [
    `EIO: ${STOPPED}`,
  ]);
  assert.deepEqual(
    await streams((stream) => followers.accept(link, { kind: 'pi' }).handle(stream)),
    [`EIO: ${STOPPED}`]
  );
  assert.equal(followers.describe(link).controlling, undefined);
  await assert.rejects(deliverWebhook(stopped, 'build', {}, { load }), { message: STOPPED });
});
