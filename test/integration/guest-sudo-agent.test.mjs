import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createApprovals, routeSudo } from '../../src/seed/approvals.js';
import { ASIDE_NOTICE, SHARED_NOTICE } from '../../src/seed/rule-keeper.js';
import { lone, memory } from './access-subscribers-fixture.mjs';
import { eventually } from './bios.mjs';
import {
  agent,
  called,
  LOCKED,
  machine,
  NOBODY,
  OPEN,
  seat,
  seated,
} from './guest-sudo-fixture.mjs';

const GUEST = 'slicc-taint:guest-1';
const OWN = '/etc/sudoers.d/cone';
const TEAM = '/etc/sudoers.d/team';

async function desk(t, { takes }) {
  const box = await machine(t);
  const seen = [];
  const state = { judges: true, takes, approve: async () => 'once' };
  const owner = {
    approve(req, options) {
      seen.push({ req, options });
      return state.approve(req, options);
    },
  };
  let nameOf = (user) => user;
  const approvals = createApprovals({ channel: lone(), nameOf: (user) => nameOf(user) });
  approvals.own();
  const sudo = routeSudo({
    agent: () => owner,
    judges: () => state.judges,
    namesGuests: () => state.takes,
    fallback: approvals.approve,
  });
  const page = await box.page(memory(NOBODY), null, { sudo });
  nameOf = page.seats.nameOf;
  page.seats.watch(agent([], OPEN, { cone: 'sliccy' }));
  const cone = await box.agentOf('cone');
  const run = (tag) => cone.run(['sudo', 'hello'], { cwd: '/', ...(tag ? { tag } : {}) });
  const waiting = () =>
    eventually(() => {
      const list = approvals.port.list();
      assert.equal(list.length, 1, `${list.length} requests wait`);
      return list[0];
    });
  return { approvals, box, cone, run, seen, state, waiting };
}

test('a guest’s sudo goes to the agent whether or not its judge decides, with the guest’s tag and without Always or a timestamp', async (t) => {
  const { approvals, run, seen, state } = await desk(t, { takes: true });
  for (const judges of [true, false]) {
    state.judges = judges;
    assert.equal((await run(GUEST)).status, 0);
    const { req } = seen.pop();
    assert.ok(req.tags.includes(GUEST));
    assert.deepEqual([req.always, req.timestamp], [false, undefined]);
  }
  assert.deepEqual(approvals.port.history(), []);
});

test('an agent that can’t name guests is never asked about a guest’s sudo: SLICC’s own dialog is, with the cone’s shown name', async (t) => {
  const { approvals, run, seen, waiting } = await desk(t, { takes: false });
  const ran = run(GUEST);
  const item = await waiting();
  assert.equal(item.requester.name, 'A guest run on sliccy');
  assert.equal(item.always, false);
  await approvals.port.decide(item.id, 'once');
  assert.equal((await ran).status, 0);
  assert.deepEqual(seen, []);
  assert.equal((await run()).status, 0);
  assert.equal(seen.length, 1);
});

test('SLICC’s own dialog uses the cone’s shown name for its own sudo too, and asks when the agent goes away', async (t) => {
  const { approvals, run, state, waiting } = await desk(t, { takes: true });
  state.approve = () => Promise.reject(Object.assign(new Error('restarting'), { code: 'EAGAIN' }));
  for (const [tag, name] of [
    [undefined, 'sliccy'],
    [GUEST, 'A guest run on sliccy'],
  ]) {
    const ran = run(tag);
    const item = await waiting();
    assert.equal(item.requester.name, name);
    await approvals.port.decide(item.id, 'deny');
    assert.equal((await ran).status, 1);
  }
});

test('a request the agent withdraws when the seat ends closes without a second dialog, and the next sudo is asked as usual', async (t) => {
  const { approvals, run, seen, state } = await desk(t, { takes: true });
  const ended = Promise.withResolvers();
  state.approve = () => ended.promise;
  const ran = run(GUEST);
  await eventually(() => assert.equal(seen.length, 1, 'the agent wasn’t asked'));
  ended.resolve('deny');
  const { status, stderr } = await ran;
  assert.equal(status, 1);
  assert.match(stderr, /denied/);
  assert.deepEqual([approvals.port.list(), approvals.port.history()], [[], []]);
  state.approve = async () => 'once';
  assert.equal((await run(GUEST)).status, 0);
});

test('a guest’s sudo that ends while the agent asks takes its request along', async (t) => {
  const { approvals, cone, seen, state } = await desk(t, { takes: true });
  state.approve = (_req, { signal }) =>
    new Promise((resolve) => signal.addEventListener('abort', () => resolve('deny')));
  const process = await cone.spawn(['sudo', 'hello'], { cwd: '/', tag: GUEST });
  await eventually(() => assert.equal(seen.length, 1, 'the agent wasn’t asked'));
  await process.signal('SIGKILL');
  await eventually(() => assert.ok(seen[0].options.signal.aborted, 'the request still waits'));
  assert.deepEqual(approvals.port.list(), []);
});

test('notices and their dialogs call a cone by its shown name, also after a reload without the agent, while rules and files keep the user', async (t) => {
  const box = await machine(t);
  await box.root.fs.writeFile(OWN, 'cone ALL=(ALL) NOPASSWD: /usr/bin/hello\n');
  await box.root.fs.writeFile(TEAM, '%sudo ALL=(ALL) NOPASSWD: /usr/bin/hello\n');
  const kept = memory(seated('cone'));
  const settled = (page) => page.seats.admit({ id: 'nobody' });
  const first = await box.page(kept);
  const connection = agent([seat('seat-0', 'cone')], LOCKED, { cone: 'sliccy' });
  first.seats.watch(connection);
  await settled(first);
  connection.end();
  const page = await box.page(kept);
  assert.equal(page.notice(SHARED_NOTICE).title, 'Some sudo rules also cover sliccy');
  assert.equal(page.notice(ASIDE_NOTICE).title, 'Sudo rules of sliccy are set aside');
  await page.notices.act(page.notice(ASIDE_NOTICE).id, 'show');
  await page.notices.act(page.notice(ASIDE_NOTICE).id, 'back:0');
  await page.notices.act(page.notice(SHARED_NOTICE).id, 'keep:0');
  assert.match(page.prompts[0].body, /\(for cone, as ALL\), in \/etc\/sudoers\.d\/cone\n/);
  for (const { body } of page.prompts) assert.match(body, /while sliccy has guests\.$/);

  const back = agent([seat('seat-0', 'cone')], LOCKED, { cone: 'sliccy' });
  page.seats.watch(back);
  await settled(page);
  page.notices.dismiss(page.notice(ASIDE_NOTICE).id);
  back.agents.set(called({ cone: 'harbor' }));
  await settled(page);
  assert.equal(page.notice(SHARED_NOTICE).title, 'Some sudo rules also cover harbor');
  assert.equal(page.notice(ASIDE_NOTICE), null);
});
