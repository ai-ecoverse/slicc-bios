import assert from 'node:assert/strict';
import { test } from 'node:test';
import { OLDER } from '../../src/seed/durable.js';
import {
  BIOS,
  browser,
  checked,
  open,
  REFUSED,
  returns,
  row,
  STUCK,
  shown,
  told,
} from './agent-start-fixture.mjs';

const WHY =
  'SLICC couldn’t open your conversations, but they are still stored. Reload the page to try again. (<b>disk I/O error</b>)';
const FULL = 'This browser’s storage is full, so the agent can’t start.';
const REGULARLY = 15 * 60 * 1000;
const failed = (error, to) => ({ state: 'failed', error, actions: ['reload'], to });
const notice = (body) => ({ ...REFUSED, body });
const agentIn = (world) => world.app.model.agent.version;

test('an agent that says why it can’t start: its words are in its row and in a notice, which both offer Reload, no check starts that version again, and a newer version is installed and starts', async (t) => {
  const world = browser('10.21.0');
  world.fails['10.21.0'] = () => told(WHY);
  await open(t, world);
  const says = () => {
    assert.deepEqual(row(world), failed(WHY, '10.21.0'));
    assert.deepEqual(shown(world), [notice(WHY)]);
    assert.deepEqual([world.starts, world.released], [['10.21.0'], ['10.21.0']]);
  };
  says();
  assert.equal(world.app.model.tabs.state().role, 'owner');

  await checked(world, returns);
  says();
  await checked(world, () => t.mock.timers.tick(REGULARLY));
  says();

  world.offline = true;
  await checked(world, returns);
  assert.match(row(world).error, /^Couldn't check the agent for updates/);
  assert.deepEqual(shown(world), [notice(WHY)]);
  world.offline = false;
  await checked(world, returns);
  says();

  await world.app.model.updates.act('agent', 'reload');
  await world.app.model.notices.act('agent:start', 'reload');
  assert.deepEqual(world.went, [BIOS, BIOS]);

  world.deployed = '10.21.1';
  await checked(world, returns);
  assert.deepEqual(world.starts, ['10.21.0', '10.21.1']);
  assert.deepEqual(row(world), { state: 'installed', error: null, actions: [], to: '10.21.1' });
  assert.deepEqual(shown(world), []);
  assert.deepEqual([world.app.model.updates.ready(), agentIn(world)], [true, '10.21.1']);
});

test('after Reload SLICC tries once more and says it again, even if the notice was dismissed, and a newer version that can’t start either says its own reason', async (t) => {
  const world = browser('10.21.0');
  world.fails['10.21.0'] = () => told(WHY);
  world.fails['10.21.1'] = () => told(FULL);
  await open(t, world);
  world.app.model.notices.dismiss('agent:start');
  await checked(world, returns);
  assert.deepEqual(shown(world), []);

  await open(t, world);
  assert.deepEqual(world.starts, ['10.21.0', '10.21.0']);
  assert.deepEqual(row(world), failed(WHY, '10.21.0'));
  assert.deepEqual(shown(world), [notice(WHY)]);

  world.app.model.notices.dismiss('agent:start');
  world.deployed = '10.21.1';
  await checked(world, returns);
  await checked(world, returns);
  assert.deepEqual(world.starts, ['10.21.0', '10.21.0', '10.21.1']);
  assert.deepEqual(row(world), failed(FULL, '10.21.1'));
  assert.deepEqual(shown(world), [notice(FULL)]);
});

test('Restart agent into a version that says why it can’t start: the same, no agent is left half running, and a newer version starts', async (t) => {
  const world = browser('10.20.4');
  await open(t, world);
  assert.deepEqual([row(world).state, agentIn(world)], ['current', '10.20.4']);

  world.fails['10.21.0'] = () => told(WHY);
  world.deployed = '10.21.0';
  await checked(world, returns);
  assert.deepEqual([row(world).state, row(world).actions], ['ready', ['restart-agent']]);
  await world.app.model.updates.act('agent', 'restart-agent');
  assert.deepEqual(row(world), failed(WHY, '10.21.0'));
  assert.deepEqual(shown(world), [notice(WHY)]);
  assert.deepEqual(world.released, ['10.20.4', '10.21.0']);

  await checked(world, returns);
  assert.deepEqual(world.starts, ['10.20.4', '10.21.0']);
  assert.deepEqual(row(world), failed(WHY, '10.21.0'));

  world.deployed = '10.21.1';
  await checked(world, returns);
  assert.deepEqual(world.starts, ['10.20.4', '10.21.0', '10.21.1']);
  assert.deepEqual([row(world).state, agentIn(world)], ['installed', '10.21.1']);
  assert.deepEqual(shown(world), []);
});

test('any other failed start keeps SLICC’s own text and Retry, shows no notice, and the next check tries again', async (t) => {
  for (const why of [
    () => new Error('the agent worker stopped unexpectedly'),
    () => Object.assign(new Error('busy'), { code: 'EBUSY' }),
    () => told(''),
  ]) {
    const world = browser('10.21.0');
    world.fails['10.21.0'] = why;
    await open(t, world);
    assert.deepEqual(row(world), {
      state: 'failed',
      error: STUCK,
      actions: ['retry'],
      to: '10.21.0',
    });
    assert.deepEqual(shown(world), []);
    const before = world.starts.length;
    delete world.fails['10.21.0'];
    await checked(world, returns);
    assert.equal(world.starts.length, before + 1);
    assert.deepEqual([row(world).state, agentIn(world)], ['current', '10.21.0']);
  }
});

test('an agent that SLICC itself doesn’t start on a newer profile keeps its row with Retry and its notice without Reload', async (t) => {
  const world = browser('10.21.0');
  world.files['.slicc/agent-profile.json'] = JSON.stringify({ durableSchema: 4, agent: '11.0.0' });
  await open(t, world);
  await checked(world, returns);
  assert.deepEqual(world.starts, []);
  assert.deepEqual(row(world), {
    state: 'failed',
    error: OLDER,
    actions: ['retry'],
    to: '10.21.0',
  });
  assert.deepEqual(shown(world), [
    {
      id: 'agent:older',
      tone: 'warning',
      title: 'SLICC didn’t start the agent',
      body: OLDER,
      actions: [],
    },
  ]);
});
