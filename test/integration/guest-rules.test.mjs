import assert from 'node:assert/strict';
import { test } from 'node:test';
import { attachKernel } from '@ai-ecoverse/slicc-kernel/node';
import { AFTER_NOTICE, ASIDE_NOTICE, SHARED_NOTICE } from '../../src/seed/rule-keeper.js';
import { SEATS_KEY } from '../../src/seed/seats.js';
import { ASIDE, ASKS, sudoRules } from '../../src/seed/sudo-rules.js';
import { agentTag } from '../../src/seed/tags.js';
import { SEAT_HELD, SESSION_KEY, seatNotices } from '../../src/seed/tray.js';
import { memory } from './access-subscribers-fixture.mjs';
import { eventually } from './bios.mjs';
import { follower, storage, tray } from './full-storage-security-fixture.mjs';
import {
  agent,
  checked,
  LOCKED,
  leading,
  machine,
  NOBODY,
  OPEN,
  seat,
  seated,
} from './guest-sudo-fixture.mjs';

const OWN = '/etc/sudoers.d/cone';
const TEAM = '/etc/sudoers.d/team';
const HELLO = 'cone ALL=(ALL) NOPASSWD: /usr/bin/hello\n';
const THRICE = 'NOPASSWD cone Cmnd /usr/bin/thrice\n';
const OTHER = '# ours\ncone-2 ALL=(ALL) NOPASSWD: ALL\n';
const GROUP = '%sudo ALL=(ALL) NOPASSWD: /usr/bin/hello\n';
const GUEST = 'slicc-taint:guest-1';
const REVIEWED = { messages: 'user', tools: 'user' };
const UNREVIEWED = { messages: 'user', tools: 'off' };
const draft = (gates = REVIEWED) => ({ agentId: 'cone', label: 'Anna', expiresAt: null, gates });
const ids = (notice) => notice.actions.map(({ id }) => id);
const put = (box, path, text) => box.root.fs.writeFile(path, text);
const asideFiles = async (box) =>
  JSON.parse((await box.text(ASIDE)) ?? '[]').map(({ file, line }) => `${file}: ${line}`);

const settled = (page) => page.seats.admit({ id: 'nobody' });
const show = async (page) => {
  await page.notices.act(page.notice(ASIDE_NOTICE).id, 'show');
  return page.notice(ASIDE_NOTICE);
};
const showAfter = (page) => page.notices.act(page.notice(AFTER_NOTICE).id, 'show');
const free = async (box, page) => {
  await box.gone(ASKS);
  await settled(page);
};

test('an invited guest gets in at once: the cone’s own rules are set aside before the link exists, every sudo asks, and the last revoked seat leaves them aside', async (t) => {
  const box = await machine(t);
  await put(box, TEAM, `${OTHER}${HELLO}`);
  const kept = memory(NOBODY);
  const page = await box.page(kept);
  await box.asks('cone', ['sudo', 'thrice']);
  const recorded = await box.text(OWN);
  assert.match(recorded, /^NOPASSWD cone /);
  assert.equal(await box.asks('cone'), 0);
  const seen = [];
  const { hub, join } = await leading(page, async () => {
    seen.push(await box.text(OWN), await box.text(TEAM), await box.text(ASKS));
  });
  const { id } = await hub.mint(draft());
  assert.deepEqual(Object.keys(JSON.parse(kept.getItem(SEATS_KEY)).seats), [id]);
  assert.deepEqual(seen.slice(0, 2), [null, OTHER]);
  assert.match(seen[2], /^Defaults:cone timestamp_timeout=0$/m);
  assert.equal(await join(id).chat(), 'open');
  assert.equal(await box.asks('cone'), 1);
  assert.equal(box.asked[0].always, false);
  assert.equal(await box.asks('cone-2'), 0);
  await checked(box);
  const cone = await box.agentOf('cone');
  await assert.rejects(cone.fs.readText(ASIDE), { code: 'EACCES' });
  const told =
    'While this cone has guests, SLICC asks before every sudo. 2 standing rules are set aside.';
  assert.equal(page.notice(ASIDE_NOTICE).body, told);
  assert.deepEqual(ids(page.notice(ASIDE_NOTICE)), ['show']);
  const { body } = await show(page);
  assert.ok(
    body.includes('1. /usr/bin/thrice (for cone, from the folder /), in /etc/sudoers.d/cone; '),
    body
  );
  assert.ok(body.includes('2. /usr/bin/hello (for cone, as ALL), in /etc/sudoers.d/team.'), body);
  assert.equal((await show(page)).body, told);
  await hub.revoke(id);
  await free(box, page);
  assert.deepEqual([await box.text(OWN), await box.text(TEAM)], [null, OTHER]);
  assert.deepEqual(await asideFiles(box), [
    `${OWN}: ${recorded.trim()}`,
    `${TEAM}: ${HELLO.trim()}`,
  ]);
  assert.equal(page.notice(ASIDE_NOTICE), null);
  await checked(box);
  assert.equal(await box.asks('cone'), 1);
  assert.equal(box.asked[0].always, true);
});

test('at a start with a guest the rules are set aside; you can put one back knowingly, a reload remembers it, and the next guest sets it aside again', async (t) => {
  const box = await machine(t);
  await put(box, TEAM, `${HELLO}${THRICE}`);
  const kept = memory(seated('cone'));
  const page = await box.page(kept);
  assert.equal(await box.text(TEAM), null);
  const notice = await show(page);
  assert.deepEqual(ids(notice), ['show', 'back:0', 'back:1']);
  page.answers.push(false);
  await page.notices.act(notice.id, 'back:0');
  assert.match(
    page.prompts[0].body,
    /^\/usr\/bin\/hello .*\nThis command then runs without asking while cone has guests\.$/
  );
  assert.equal(await box.text(TEAM), null);
  page.answers.push(true);
  await page.notices.act(notice.id, 'back:0');
  assert.equal(await box.text(TEAM), HELLO);
  assert.deepEqual(ids(page.notice(ASIDE_NOTICE)), ['show', 'back:0']);
  const reloaded = await box.page(kept);
  assert.equal(await box.text(TEAM), HELLO);
  assert.equal(await box.asks('cone'), 0);
  const { hub } = await leading(reloaded);
  await hub.mint(draft());
  assert.equal(await box.text(TEAM), null);
  assert.equal(await box.asks('cone'), 1);
});

test('no rule can be put back while a guest’s tool calls aren’t all reviewed, and one that was put back is set aside again', async (t) => {
  const box = await machine(t);
  await put(box, TEAM, HELLO);
  const page = await box.page(memory(seated('cone')));
  page.answers.push(true);
  await page.notices.act((await show(page)).id, 'back:0');
  assert.equal(await box.text(TEAM), HELLO);
  const connection = agent([seat('seat-0', 'cone', { alwaysTools: [{ tool: 'bash' }] })]);
  page.seats.watch(connection);
  await box.gone(TEAM);
  await settled(page);
  assert.deepEqual(ids(page.notice(ASIDE_NOTICE)), ['show']);
  assert.match(page.notice(ASIDE_NOTICE).body, /None can go back while/);
  connection.guests.set([seat('seat-0', 'cone', { gates: UNREVIEWED })]);
  await settled(page);
  assert.deepEqual(ids(page.notice(ASIDE_NOTICE)), ['show']);
});

test('for rules that others share the guest waits until you have set aside or kept each one; cancelling chooses nothing, and those set aside stay aside after the guest', async (t) => {
  const box = await machine(t);
  const base = '%sudo Cmnd *\n';
  const all = 'NOPASSWD ALL Cmnd /usr/bin/hello\n';
  await put(box, TEAM, `${GROUP}${OTHER}`);
  await put(box, '/etc/sudoers.d/all', all);
  await put(box, '/etc/sudoers', `${base}${THRICE}`);
  const kept = memory(NOBODY);
  const page = await box.page(kept);
  const { hub, join } = await leading(page);
  const { id } = await hub.mint(draft());
  const guest = join(id);
  assert.equal(await guest.chat(), SEAT_HELD);
  const notice = page.notice(SHARED_NOTICE);
  assert.equal(notice.dismissible, false);
  assert.match(notice.body, /^These commands run without asking while this cone has guests: 1\. /);
  for (const says of [
    '1. /usr/bin/thrice (for cone), in /etc/sudoers; ',
    '2. /usr/bin/hello (for every user), in /etc/sudoers.d/all; ',
    '3. /usr/bin/hello (for the group sudo, as ALL), in /etc/sudoers.d/team.',
  ])
    assert.ok(notice.body.includes(says), notice.body);
  assert.deepEqual(ids(notice), ['aside:0', 'keep:0', 'aside:1', 'keep:1', 'aside:2', 'keep:2']);
  page.answers.push(false);
  await page.notices.act(notice.id, 'keep:1');
  assert.equal(page.notice(SHARED_NOTICE).body, notice.body);
  assert.equal(await guest.chat(), SEAT_HELD);
  page.answers.push(true);
  await page.notices.act(notice.id, 'keep:1');
  assert.match(page.prompts[1].body, /^\/usr\/bin\/hello \(for every user\), in /);
  assert.equal(await guest.chat(), SEAT_HELD);
  for (const left of [1, 0]) {
    await page.notices.act(page.notice(SHARED_NOTICE).id, `aside:${left}`);
    await checked(box);
  }
  assert.equal(page.notice(SHARED_NOTICE), null);
  assert.equal(await guest.chat(), 'open');
  assert.deepEqual(
    [await box.text('/etc/sudoers'), await box.text('/etc/sudoers.d/all'), await box.text(TEAM)],
    [base, all, OTHER]
  );
  const reloaded = await box.page(kept);
  assert.equal(reloaded.notice(SHARED_NOTICE), null);
  const again = await leading(reloaded);
  assert.equal(await again.join(id).chat(), 'open');
  await again.hub.revoke(id);
  await free(box, reloaded);
  assert.deepEqual([await box.text('/etc/sudoers'), await box.text(TEAM)], [base, OTHER]);
  assert.equal(reloaded.notice(AFTER_NOTICE).body, '2 sudo rules are still set aside.');
});

test('a rule that turns up later is set aside while the guest stays connected; one that others share makes the guest wait again', async (t) => {
  const box = await machine(t);
  const page = await box.page(memory(NOBODY));
  const { hub, join } = await leading(page);
  const { id } = await hub.mint(draft());
  const guest = join(id);
  assert.equal(await guest.chat(), 'open');
  await put(box, OWN, HELLO);
  await box.gone(OWN);
  await settled(page);
  assert.equal(guest.closed(), null);
  await put(box, TEAM, GROUP);
  await eventually(() => assert.ok(guest.closed(), 'the link is still open'));
  const back = join(id);
  assert.equal(await back.chat(), SEAT_HELD);
  assert.ok(page.notice(SHARED_NOTICE));
  await page.notices.act(page.notice(SHARED_NOTICE).id, 'aside:0');
  assert.equal(await back.chat(), 'open');
});

test('no shared rule can be kept while a guest’s tool calls aren’t all reviewed, even one kept before', async (t) => {
  const box = await machine(t);
  await put(box, TEAM, GROUP);
  const page = await box.page(memory(NOBODY));
  const { hub, join } = await leading(page);
  const { id } = await hub.mint(draft());
  page.answers.push(true);
  await page.notices.act(page.notice(SHARED_NOTICE).id, 'keep:0');
  const guest = join(id);
  assert.equal(await guest.chat(), 'open');
  page.seats.watch(agent([seat(id, 'cone', { alwaysTools: [{ tool: 'bash' }] })]));
  await eventually(() => assert.ok(guest.closed(), 'the link is still open'));
  await settled(page);
  assert.deepEqual(ids(page.notice(SHARED_NOTICE)), ['aside:0']);
  assert.match(page.notice(SHARED_NOTICE).body, /None can be kept while/);
  await hub.revoke(id);
  const off = await box.page(memory(NOBODY));
  const later = await leading(off);
  await later.hub.mint(draft(UNREVIEWED));
  assert.deepEqual(ids(off.notice(SHARED_NOTICE)), ['aside:0']);
});

test('a scoop that the cone’s guests can start is covered: its rules, its own Always and its leftovers; another cone’s scoop isn’t', async (t) => {
  const box = await machine(t);
  const { users } = box.kernel;
  await users.add({ name: 'scoop-mine', groups: ['cone'], homeGroup: 'cone' });
  await users.add({ name: 'scoop-theirs', groups: ['cone-2', 'cone'], homeGroup: 'cone-2' });
  const rule = (name) => `${name} ALL=(ALL) NOPASSWD: /usr/bin/hello\n`;
  const all = ['scoop-mine', 'scoop-new', 'scoop-theirs'].map(rule);
  await put(box, TEAM, all.join(''));
  const page = await box.page(memory(seated('cone')));
  assert.equal(await box.text(TEAM), all[2]);
  assert.match(page.notice(ASIDE_NOTICE).body, /2 standing rules are set aside/);
  assert.match(await box.text(ASKS), /^Defaults:scoop-mine timestamp_timeout=0$/m);
  const asking = page.seats.asking(async ({ always }) => (always ? 'always' : 'once'));
  const answers = [];
  for (const user of ['scoop-mine', 'scoop-new', 'scoop-theirs', 'cone-2', 'nobody'])
    answers.push(await asking({ user, always: true }));
  assert.deepEqual(answers, ['once', 'once', 'always', 'always', 'always']);
  const scoop = await attachKernel(
    await box.kernel.connect({ user: 'scoop-mine', tag: agentTag('scoop:mine') })
  );
  const left = await scoop.openTerminal(['between'], { cwd: '/', tag: GUEST });
  const later = await box.page(memory(NOBODY));
  assert.equal(await box.text(TEAM), all[2]);
  left.close();
  await left.ended;
  later.timers.fire();
  await box.gone(ASKS);
  await settled(later);
  assert.equal(await box.text(TEAM), all[2]);
  assert.equal(later.notice(AFTER_NOTICE).body, '2 sudo rules are still set aside.');
});

test('an invitation from another tab shows both notices there, without their buttons', async (t) => {
  const box = await machine(t);
  await put(box, TEAM, GROUP);
  await put(box, OWN, THRICE);
  const page = await box.page(memory(NOBODY));
  const { hub, join, leader } = await leading(page);
  const shown = [];
  const notices = { show: (notice) => shown.push(notice), remove() {} };
  const guests = await follower(t, { ...leader, guests: hub }, tray(storage()), notices);
  const { id } = await guests.mint(draft());
  assert.equal(await join(id).chat(), SEAT_HELD);
  assert.deepEqual(
    shown.map((notice) => [notice.title, notice.actions.length, notice.dismissible]),
    [
      ['Some sudo rules also cover cone', 0, undefined],
      ['Sudo rules of cone are set aside', 0, undefined],
    ]
  );
  for (const { body } of shown) assert.match(body, /in the tab that runs SLICC\.$/);
  await guests.revoke(id);
  await free(box, page);
  const own = seatNotices(hub, { show: assert.fail, remove() {} });
  await own.mint(draft());
});

test('after the seat has ended, a process or a crontab line the guest left keeps the rules aside and Always away, also across a reload', async (t) => {
  const box = await machine(t);
  await put(box, OWN, HELLO);
  const kept = memory(NOBODY);
  const page = await box.page(kept);
  const { hub } = await leading(page);
  const { id } = await hub.mint(draft());
  const cone = await box.agentOf('cone');
  const left = await cone.openTerminal(['between'], { cwd: '/', tag: GUEST });
  await cone.run(['crontab', '-'], { cwd: '/', stdin: '17 3 * * * true\n', tag: GUEST });
  await hub.revoke(id);
  await settled(page);
  assert.equal(await box.text(OWN), null);
  assert.equal(await box.asks('cone', ['sudo', 'thrice']), 1);
  assert.equal(box.asked[0].always, false);
  left.close();
  await left.ended;
  const reloaded = await box.page(kept);
  assert.equal(await box.text(OWN), null);
  assert.equal(await box.asks('cone', ['thrice']), 3);
  await cone.run(['crontab', '-r'], { cwd: '/' });
  await free(box, reloaded);
  assert.equal(await box.text(OWN), null);
  assert.equal(reloaded.notice(ASIDE_NOTICE), null);
  assert.ok(reloaded.notice(AFTER_NOTICE));
});

test('a process the guest left is noticed when it ends', async (t) => {
  const box = await machine(t);
  await put(box, OWN, HELLO);
  const cone = await box.agentOf('cone');
  const left = await cone.openTerminal(['between'], { cwd: '/', tag: GUEST });
  const page = await box.page(memory(NOBODY));
  assert.equal(await box.text(OWN), null);
  left.close();
  await left.ended;
  assert.equal(page.notice(AFTER_NOTICE), null);
  page.timers.fire();
  await free(box, page);
  assert.equal(await box.text(OWN), null);
  assert.ok(page.notice(AFTER_NOTICE));
});

test('a guest’s sudo is never offered Always, even in a cone that has no guest', async (t) => {
  const box = await machine(t);
  await box.page(memory(NOBODY), { answer: 'always', timestamp: true });
  const cone = await box.agentOf('cone');
  const { status } = await cone.run(['sudo', 'hello'], { cwd: '/', tag: GUEST });
  assert.equal(status, 0);
  assert.deepEqual([box.asked[0].always, box.asked[0].timestamp], [false, undefined]);
  assert.equal(await box.text(OWN), null);
});

test('until SLICC knows which cones have guests, every cone’s own rules are aside, and they come back once it knows of none', async (t) => {
  const box = await machine(t);
  await put(box, TEAM, OTHER);
  await put(box, OWN, HELLO);
  const page = await box.page(memory({ [SESSION_KEY]: '{}' }));
  assert.equal(await box.text(TEAM), '# ours\n');
  assert.equal(await box.text(OWN), null);
  assert.deepEqual(page.notices.list(), []);
  const connection = agent([], LOCKED);
  page.seats.watch(connection);
  page.timers.fire();
  await settled(page);
  assert.equal(await box.text(OWN), null);
  connection.vault.set(OPEN);
  page.timers.fire();
  await box.gone(ASKS);
  assert.equal(await box.text(TEAM), OTHER);
  assert.equal(await box.text(OWN), HELLO);
  assert.deepEqual(page.notices.list(), []);
});

test('no guest gets in while SLICC can’t read or trust the rules it set aside, and it doesn’t write over them', async (t) => {
  const box = await machine(t);
  await put(box, OWN, HELLO);
  const page = await box.page(memory(seated('cone')));
  const { hub, join } = await leading(page);
  const good = await box.text(ASIDE);
  const connected = join('seat-0');
  assert.equal(await connected.chat(), 'open');
  box.warned.expect = true;
  for (const bad of ['not JSON', JSON.stringify([{ file: '/etc/passwd', line: HELLO.trim() }])]) {
    await put(box, ASIDE, bad);
    assert.equal(await join('seat-0').chat(), SEAT_HELD);
    await assert.rejects(hub.mint(draft()));
    assert.equal(await box.text(ASIDE), bad);
  }
  assert.ok(connected.closed());
  await box.root.fs.rm(ASIDE);
  await box.root.fs.symlink('/home/cone/rules', ASIDE);
  assert.equal(await join('seat-0').chat(), SEAT_HELD);
  await box.root.fs.rm(ASIDE);
  await put(box, ASIDE, good);
  assert.equal(await join('seat-0').chat(), 'open');
  const { rules } = box;
  assert.deepEqual(
    (await rules.aside(['cone'])).map(({ command }) => command),
    ['/usr/bin/hello']
  );
});

test('a change that visudo -c finds fault with is undone, and no guest is invited until it works', async (t) => {
  const box = await machine(t);
  await put(box, OWN, HELLO);
  let faulty = true;
  let changed = false;
  const attach = async (port) => {
    const client = await attachKernel(port);
    const rm = async (...args) => {
      await client.fs.rm(...args);
      changed = true;
    };
    const run = async (...args) => {
      const ran = await client.run(...args);
      return faulty && changed ? { ...ran, stderr: `${ran.stderr}visudo: a fault\n` } : ran;
    };
    return { ...client, run, fs: { ...client.fs, rm } };
  };
  const using = sudoRules({ kernel: () => box.kernel, attach });
  const page = await box.page(memory(NOBODY), 'always', { using });
  const { hub, leader } = await leading(page);
  const before = leader.requests.length;
  box.warned.expect = true;
  await assert.rejects(hub.mint(draft()), /wouldn’t pass visudo -c/);
  assert.equal(await box.text(OWN), HELLO);
  assert.equal(leader.requests.length, before);
  faulty = false;
  await hub.mint(draft());
  assert.equal(await box.text(OWN), null);
});

test('a guest whose cone SLICC can’t read guards every cone at once, and an expired seat guards none', async (t) => {
  const box = await machine(t);
  const page = await box.page(memory(NOBODY));
  const asking = page.seats.asking(async ({ always }) => (always ? 'always' : 'once'));
  const request = { user: 'cone', always: true };
  assert.equal(await asking(request), 'always');
  page.seats.watch(agent([seat('a', 'waiting for the vault')]));
  assert.equal(await asking(request), 'once');
  const over = { seats: { a: { cone: 'cone', until: 1, reviewed: true } } };
  const expired = await box.page(memory({ [SEATS_KEY]: JSON.stringify(over) }));
  assert.equal(await expired.seats.admit({ id: 'a' }), true);
  assert.equal(await box.asks('cone', ['thrice']), 1);
});

test('a crash at any write loses no rule: each one is active or aside, and the next start finishes the move, there and back', async (t) => {
  for (let at = 1; ; at += 1) {
    const box = await machine(t);
    await put(box, TEAM, `${OTHER}${HELLO}${THRICE}`);
    await put(box, OWN, HELLO);
    box.warned.expect = true;
    let writes = 0;
    const crashing = async (port) => {
      const client = await attachKernel(port);
      const counted =
        (name) =>
        async (...args) => {
          writes += 1;
          if (writes >= at) throw new Error('the tab closed');
          return client.fs[name](...args);
        };
      const fs = { ...client.fs, writeFile: counted('writeFile'), rm: counted('rm') };
      return { ...client, fs };
    };
    const using = sudoRules({ kernel: () => box.kernel, attach: crashing });
    const whole = async () => {
      const text = `${await box.text(TEAM)}${await box.text(OWN)}${await asideFiles(box)}`;
      for (const rule of [OTHER, HELLO, THRICE])
        assert.ok(text.includes(rule.trim()), `${at}: ${rule}`);
      const active = `${await box.text(TEAM)}`.split('\n').filter(Boolean);
      assert.equal(new Set(active).size, active.length, `${at}: a rule is active twice`);
    };
    const kept = memory(seated('cone'));
    await box.page(kept, 'always', { using });
    await whole();
    const there = writes < at;
    await box.page(kept);
    assert.deepEqual([await box.text(TEAM), await box.text(OWN)], [OTHER, null]);
    assert.equal((await asideFiles(box)).length, 3);
    writes = 0;
    const restoring = async (page) => {
      const notice = page.notice(AFTER_NOTICE);
      page.answers.push(true);
      if (notice) await page.notices.act(notice.id, notice.actions.at(-1).id);
    };
    await restoring(await box.page(memory(NOBODY), 'always', { using })).catch(() => undefined);
    await whole();
    const back = writes < at;
    const last = await box.page(memory(NOBODY));
    if (last.notice(AFTER_NOTICE)?.actions.length === 1) await showAfter(last);
    await restoring(last);
    assert.deepEqual(
      [await box.text(TEAM), await box.text(OWN)],
      [`${OTHER}${HELLO}${THRICE}`, HELLO]
    );
    assert.deepEqual(await asideFiles(box), []);
    await checked(box);
    if (there && back) return assert.ok(at > 4, `only ${at - 1} writes were cut`);
  }
});
