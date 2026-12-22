import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AFTER_NOTICE, ASIDE_NOTICE, SHARED_NOTICE } from '../../src/seed/rule-keeper.js';
import { SEATS_KEY } from '../../src/seed/seats.js';
import { ASIDE, ASKS } from '../../src/seed/sudo-rules.js';
import { memory } from './access-subscribers-fixture.mjs';
import { agent, checked, leading, machine, NOBODY, OPEN, seated } from './guest-sudo-fixture.mjs';

const OWN = '/etc/sudoers.d/cone';
const TEAM = '/etc/sudoers.d/team';
const HELLO = 'cone ALL=(ALL) NOPASSWD: /usr/bin/hello\n';
const THRICE = 'NOPASSWD cone Cmnd /usr/bin/thrice\n';
const GROUP = '%sudo ALL=(ALL) NOPASSWD: /usr/bin/hello\n';
const draft = (agentId = 'cone') => ({
  agentId,
  label: 'Anna',
  expiresAt: null,
  gates: { messages: 'user', tools: 'user' },
});
const put = (box, path, text) => box.root.fs.writeFile(path, text);
const settled = (page) => page.seats.admit({ id: 'nobody' });
const act = (page, action, id = AFTER_NOTICE) => page.notices.act(page.notice(id).id, action);
const labels = (page) => page.notice(AFTER_NOTICE).actions.map(({ label }) => label);

async function visited(page, box, cone = 'cone') {
  const { hub } = await leading(page);
  const { id } = await hub.mint(draft(cone));
  await hub.revoke(id);
  await box.gone(ASKS);
  await settled(page);
  return hub;
}

test('after the last guest the rules stay aside, across a reload too, and a notice puts back one or all; until then sudo asks and offers Always', async (t) => {
  const box = await machine(t);
  await put(box, OWN, THRICE);
  await put(box, TEAM, HELLO);
  const kept = memory(NOBODY);
  const first = await box.page(kept, 'once');
  first.seats.watch(agent([], OPEN, { cone: 'sliccy' }));
  await visited(first, box);
  const notice = first.notice(AFTER_NOTICE);
  assert.equal(notice.title, 'sliccy has no guests any more');
  assert.equal(notice.body, '2 sudo rules are still set aside.');
  assert.deepEqual(labels(first), ['Show rules', 'Put all back…']);
  assert.equal(await box.asks('cone'), 1);
  assert.equal(box.asked[0].always, true);
  first.notices.dismiss(notice.id);
  await settled(first);
  assert.equal(first.notice(AFTER_NOTICE), null);

  const page = await box.page(kept);
  assert.deepEqual([await box.text(OWN), await box.text(TEAM)], [null, null]);
  assert.equal(page.notice(AFTER_NOTICE).title, 'sliccy has no guests any more');
  await act(page, 'show');
  assert.deepEqual(labels(page), ['Hide rules', 'Put back 1…', 'Put back 2…', 'Put all back…']);
  assert.equal(
    page.notice(AFTER_NOTICE).body,
    '2 sudo rules are still set aside. 1. /usr/bin/thrice (for cone), in /etc/sudoers.d/cone; 2. /usr/bin/hello (for cone, as ALL), in /etc/sudoers.d/team.'
  );
  page.answers.push(false, false);
  await act(page, 'back:1');
  await act(page, 'all');
  assert.deepEqual([await box.text(OWN), await box.text(TEAM)], [null, null]);
  assert.deepEqual(
    page.prompts.map(({ title, body }) => [title, body]),
    [
      [
        'Put this rule back?',
        '/usr/bin/hello (for cone, as ALL), in /etc/sudoers.d/team\nThis command then runs without asking.',
      ],
      [
        'Put 2 rules back?',
        '/usr/bin/thrice (for cone), in /etc/sudoers.d/cone\n/usr/bin/hello (for cone, as ALL), in /etc/sudoers.d/team\nThese commands then run without asking.',
      ],
    ]
  );
  page.answers.push(true);
  await act(page, 'back:1');
  assert.deepEqual([await box.text(OWN), await box.text(TEAM)], [null, HELLO]);
  assert.equal(await box.asks('cone'), 0);
  assert.deepEqual(labels(page), ['Hide rules', 'Put back 1…']);
  await act(page, 'show');
  assert.equal(page.notice(AFTER_NOTICE).body, '1 sudo rule is still set aside.');

  await visited(page, box);
  assert.equal(await box.text(TEAM), null);
  page.answers.push(true);
  await act(page, 'all');
  assert.deepEqual([await box.text(OWN), await box.text(TEAM)], [THRICE, HELLO]);
  assert.equal(page.notice(AFTER_NOTICE), null);
  await checked(box);
});

test('an invitation that fails leaves no guest, so the rules come back by themselves and no notice shows', async (t) => {
  const box = await machine(t);
  await put(box, OWN, HELLO);
  const page = await box.page(memory(NOBODY));
  let during;
  const { hub } = await leading(page, async () => {
    during = await box.text(OWN);
    throw new Error('the hub is away');
  });
  await assert.rejects(hub.mint(draft()), /the hub is away/);
  assert.equal(during, null);
  await box.gone(ASKS);
  await settled(page);
  assert.equal(await box.text(OWN), HELLO);
  assert.deepEqual(page.notices.list(), []);
});

test('a shared rule you set aside stays aside for the cone that had the guest, and isn’t offered while another cone’s guest needs it aside', async (t) => {
  const box = await machine(t);
  await put(box, TEAM, GROUP);
  const page = await box.page(memory(NOBODY));
  const { hub } = await leading(page);
  const mine = await hub.mint(draft());
  await act(page, 'aside:0', SHARED_NOTICE);
  const theirs = await hub.mint(draft('cone-2'));
  await hub.revoke(mine.id);
  await settled(page);
  assert.equal(await box.text(TEAM), null);
  assert.equal(page.notice(AFTER_NOTICE), null);
  assert.equal(page.notice(ASIDE_NOTICE).title, 'Sudo rules of cone-2 are set aside');
  await hub.revoke(theirs.id);
  await box.gone(ASKS);
  await settled(page);
  assert.deepEqual(
    page.notices.list().map(({ title }) => title),
    ['cone has no guests any more', 'cone-2 has no guests any more']
  );
  await act(page, 'show');
  page.answers.push(true);
  await act(page, 'back:0');
  assert.equal(await box.text(TEAM), GROUP);
  assert.deepEqual(page.notices.list(), []);
});

test('a guest invited while you are asked about putting a rule back keeps it aside', async (t) => {
  const box = await machine(t);
  await put(box, OWN, HELLO);
  const page = await box.page(memory(NOBODY));
  const hub = await visited(page, box);
  await act(page, 'show');
  const { id } = page.notice(AFTER_NOTICE);
  const answer = page.hold();
  const acting = page.notices.act(id, 'back:0');
  await hub.mint(draft());
  answer(true);
  await acting;
  assert.equal(await box.text(OWN), null);
  assert.equal(page.notice(AFTER_NOTICE), null);
  assert.ok(page.notice(ASIDE_NOTICE));
});

test('a rule you allow again with Always leaves the notice', async (t) => {
  const box = await machine(t);
  const page = await box.page(memory(NOBODY));
  await box.asks('cone', ['sudo', 'thrice']);
  const recorded = await box.text(OWN);
  await visited(page, box);
  assert.equal(await box.text(OWN), null);
  assert.ok(page.notice(AFTER_NOTICE));
  assert.equal(await box.asks('cone', ['sudo', 'thrice']), 1);
  await settled(page);
  assert.equal(await box.text(OWN), recorded);
  assert.equal(page.notice(AFTER_NOTICE), null);
  assert.equal(await box.text(ASIDE), '[]');
});

test('rules an earlier SLICC set aside for a guest stay aside when the seat ran out while SLICC was closed', async (t) => {
  const box = await machine(t);
  await put(box, OWN, HELLO);
  await box.page(memory(seated('cone')));
  await put(box, ASIDE, JSON.stringify([{ file: OWN, line: HELLO.trim() }]));
  const over = { seats: { a: { cone: 'cone', until: 1, reviewed: true } } };
  const page = await box.page(memory({ [SEATS_KEY]: JSON.stringify(over) }));
  assert.equal(await box.text(OWN), null);
  assert.equal(page.notice(AFTER_NOTICE).body, '1 sudo rule is still set aside.');
});
