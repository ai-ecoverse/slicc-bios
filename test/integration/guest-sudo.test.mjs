import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createApprovals, routeSudo } from '../../src/seed/approvals.js';
import { SEATS_KEY } from '../../src/seed/seats.js';
import { ASKS } from '../../src/seed/sudo-rules.js';
import { SESSION_KEY } from '../../src/seed/tray.js';
import { lone, memory } from './access-subscribers-fixture.mjs';
import { eventually } from './bios.mjs';
import {
  agent,
  checked,
  LOCKED,
  machine,
  NOBODY,
  OPEN,
  seat,
  seated,
} from './guest-sudo-fixture.mjs';

test('a cone without guests keeps Always and the sudo timestamp', async (t) => {
  const box = await machine(t);
  const kept = memory(NOBODY);
  await box.page(kept, { answer: 'once', timestamp: true });
  assert.equal(await box.asks('cone', ['thrice']), 1);
  assert.equal(box.asked[0].always, true);
  await box.page(kept, 'always');
  assert.equal(await box.asks('cone-2'), 1);
  assert.equal(await box.asks('cone-2'), 0);
  assert.equal(await box.text(ASKS), null);
});

test('a cone with a guest is asked before every sudo, and another cone is not affected', async (t) => {
  const box = await machine(t);
  const kept = memory(seated('cone'));
  await box.page(kept, { answer: 'always', timestamp: true });
  assert.equal(await box.asks('cone', ['thrice']), 3);
  for (const { always, timestamp } of box.asked)
    assert.deepEqual({ always, timestamp }, { always: false, timestamp: undefined });
  assert.equal(await box.text('/etc/sudoers.d/cone'), null);
  assert.match(await box.text(ASKS), /^Defaults:cone timestamp_timeout=0$/m);
  await checked(box);
  assert.equal(await box.asks('cone-2', ['thrice']), 1);
  assert.match(await box.text('/etc/sudoers.d/cone-2'), /^NOPASSWD cone-2 /);
});

test("SLICC's own dialog offers a cone with a guest no Always, and a deny keeps its message", async (t) => {
  const box = await machine(t);
  const approvals = createApprovals({ channel: lone() });
  approvals.own();
  const answers = { approve: null };
  const sudo = routeSudo({
    agent: () => answers,
    judges: () => answers.approve !== null,
    fallback: approvals.approve,
  });
  await box.page(memory(seated('cone')), null, { sudo });
  const ran = box.run(['sudo', 'hello'], 'cone');
  const [item] = await eventually(() => {
    const list = approvals.port.list();
    assert.equal(list.length, 1, `${list.length} requests wait`);
    return list;
  });
  assert.equal(item.always, false);
  await assert.rejects(approvals.port.decide(item.id, 'always'), /isn't offered/);
  await approvals.port.decide(item.id, 'once');
  assert.equal((await ran).status, 0);
  answers.approve = async () => ({ answer: 'deny', message: 'sudo: not today' });
  assert.match((await box.run(['sudo', 'hello'], 'cone')).stderr, /not today/);
  answers.approve = async () => 'always';
  assert.equal((await box.run(['sudo', 'hello'], 'cone')).status, 0);
  assert.equal(await box.text('/etc/sudoers.d/cone'), null);
});

test('a browser that never led a tray has no guests; otherwise, until the agent has said which cones have guests, every cone is asked before every sudo', async (t) => {
  const box = await machine(t);
  await box.page(memory(), { answer: 'once', timestamp: true });
  assert.equal(await box.asks('cone', ['thrice']), 1);
  await box.page(memory({ [SEATS_KEY]: 'not JSON' }));
  assert.equal(await box.asks('cone', ['thrice']), 3);
  const kept = memory({ [SESSION_KEY]: '{}' });
  const page = await box.page(kept);
  assert.equal(await box.asks('cone', ['thrice']), 3);
  const connection = agent([], LOCKED);
  page.seats.watch(connection);
  page.timers.fire();
  assert.equal(await box.asks('cone-2', ['thrice']), 3);
  assert.equal(kept.getItem(SEATS_KEY), null);
  connection.vault.set(OPEN);
  page.timers.fire();
  await box.gone(ASKS);
  await page.seats.admit({ id: 'nobody' });
  assert.deepEqual(JSON.parse(kept.getItem(SEATS_KEY)).seats, {});
  assert.equal(await box.asks('cone', ['thrice']), 1);
});

test('a seat the agent lists counts across a reload and an absent agent, until the agent drops it', async (t) => {
  const box = await machine(t);
  const kept = memory(NOBODY);
  const first = await box.page(kept);
  const connection = agent([seat('a', 'cone'), seat('b', 'cone')]);
  first.seats.watch(connection);
  assert.equal(await box.asks('cone', ['thrice']), 3);
  connection.end();
  await box.page(kept);
  assert.equal(await box.asks('cone', ['thrice']), 3);
  const later = await box.page(kept);
  const back = agent([], LOCKED);
  later.seats.watch(back);
  later.timers.fire();
  assert.equal(await box.asks('cone', ['thrice']), 3);
  back.guests.set([seat('a', '…'), seat('b', '…')]);
  back.guests.set([seat('b', '…')]);
  assert.equal(await box.asks('cone', ['thrice']), 3);
  assert.equal(await box.asks('cone-2', ['thrice']), 1);
  back.guests.set([]);
  await box.gone(ASKS);
  await later.seats.admit({ id: 'nobody' });
  assert.equal(await box.asks('cone', ['thrice']), 1);
});

test('a sudo timestamp that is open when a guest is invited lets no further command through', async (t) => {
  for (const invited of [false, true]) {
    const box = await machine(t);
    const page = await box.page(memory(NOBODY), { answer: 'once', timestamp: true });
    const hub = page.seats.hub({ mint: async () => ({ id: 'minted', url: null }) });
    let shown = '';
    const ready = (times) =>
      eventually(() => assert.equal(shown.split('ready').length - 1, times, shown));
    const cone = await box.agentOf('cone');
    const terminal = await cone.openTerminal(['between'], { cwd: '/' });
    terminal.onData = (bytes) => {
      shown += new TextDecoder().decode(bytes);
    };
    await ready(1);
    assert.equal(box.asked.length, 1);
    if (invited) await hub.mint({ agentId: 'cone', label: 'Anna', expiresAt: null });
    terminal.write('\n');
    await ready(2);
    assert.equal(box.asked.length, invited ? 2 : 1);
    terminal.close();
  }
});
