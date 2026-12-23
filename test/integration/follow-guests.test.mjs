import assert from 'node:assert/strict';
import { test } from 'node:test';
import { agentUp, connectAccount, listsAccount, ready } from './bios.mjs';
import { startHub } from './fake-hub.mjs';
import {
  asked,
  closeAnswered,
  deep,
  EARLIER,
  guestFollows,
  guestProbes,
  guestSeesFromInvitation,
  guestSudo,
  guests,
  KEY,
  LABEL,
  ownerSteers,
  owners,
  revokeSeats,
  seats,
  shootGuest,
  transcript,
} from './follow-guests-fixture.mjs';
import { shoot } from './shots.mjs';

const policy = (owner, path, text) =>
  owner.evaluate(
    async (at, content) => {
      const client = await globalThis.sliccKernelClient();
      try {
        if (content) await client.fs.writeFile(at, content);
        return (await client.fs.exists(at)) ? await client.fs.readText(at) : null;
      } finally {
        await client.close();
      }
    },
    path,
    text
  );

function noticed(owner) {
  const click = async (selector) => {
    await owner.until((found) => !!window.deep(found), selector);
    await owner.evaluate((found) => window.deep(found).click(), selector);
  };
  const answer = async (heading, button) => {
    await owner.until((text) => window.deep('slicc-confirm')?.heading === text, heading);
    await owner.evaluate(
      (found) => window.deep('slicc-confirm').shadowRoot.querySelector(found).click(),
      button
    );
  };
  const titled = async (selector, title) =>
    assert.equal(
      await owner.evaluate((found) => window.deep(found, '.title').textContent, selector),
      title
    );
  return { answer, click, titled };
}

async function guestRules({ cone, guest, owner }) {
  const { answer, click, titled } = noticed(owner);
  const OWN = `/etc/sudoers.d/${cone.id}`;
  const TEAM = '/etc/sudoers.d/team';
  const aside = `[data-notice="guest-rules-aside:${cone.id}"]`;
  const shared = `[data-notice="guest-rules:${cone.id}"]`;
  const rule = `${cone.id} ALL=(ALL) NOPASSWD: /usr/bin/true\n`;

  await closeAnswered(owner);
  await policy(owner, OWN, rule);
  await click(`${aside} [data-action=show]`);
  await owner.until((found) => !!window.deep(found), `${aside} [data-action="back:0"]`);
  assert.equal(await policy(owner, OWN), null);
  assert.match(
    await owner.evaluate((found) => window.deep(found).textContent, aside),
    /asks before every sudo\. 1 standing rule is set aside\. 1\. \/usr\/bin\/true \(for /
  );
  await titled(aside, `Sudo rules of ${cone.name} are set aside`);
  await shoot(owner, 'guests-rules-aside', { show: 'chat', target: aside });
  await click(`${aside} [data-action="back:0"]`);
  await owner.until(() => window.deep('slicc-confirm')?.heading === 'Put this rule back?');
  assert.equal(
    await owner.evaluate(() => {
      const { shadowRoot } = window.deep('slicc-confirm');
      return getComputedStyle(shadowRoot.querySelector('#body')).whiteSpace;
    }),
    'pre-line'
  );
  await shoot(owner, 'guests-rule-back', {});
  await answer('Put this rule back?', '[data-cancel]');
  await owner.until(() => !window.deep('slicc-confirm'));
  assert.equal(await policy(owner, OWN), null);
  assert.ok(
    await guest.evaluate(() => !document.querySelector('slicc-chat').hidden),
    'the guest lost the chat'
  );

  await policy(owner, TEAM, '%sudo ALL=(ALL) NOPASSWD: /usr/bin/true\n');
  await guest.within(
    60000,
    () =>
      document.querySelector('[data-seat-state]')?.textContent === 'Waiting for the owner…' &&
      document.querySelector('slicc-chat').hidden
  );
  await click(`${shared} [data-action="keep:0"]`);
  await answer('Keep this rule?', '[data-cancel]');
  await owner.until(() => !window.deep('slicc-confirm'));
  await owner.until((found) => !!window.deep(found), shared);
  await titled(shared, `Some sudo rules also cover ${cone.name}`);
  await shoot(owner, 'guests-rules-shared', { show: 'chat', target: shared });
  await click(`${shared} [data-action="aside:0"]`);
  await guest.within(60000, () => {
    const chat = document.querySelector('slicc-chat');
    return !chat.hidden && chat.model?.seat?.label === 'Anna';
  });
  assert.equal(await policy(owner, TEAM), null);
}

async function rulesAfter({ cone, owner }) {
  const { answer, click, titled } = noticed(owner);
  const after = `[data-notice="guest-rules-after:${cone.id}"]`;
  const asRoot = (argv) =>
    owner.evaluate(async (given) => {
      const client = await globalThis.sliccKernelClient();
      try {
        return (await client.run(given, { cwd: '/' })).status;
      } finally {
        await client.close();
      }
    }, argv);
  assert.equal(await asRoot(['crontab', '-u', cone.id, '-r']), 0);
  await owner.within(90000, (found) => !!window.deep(found), after);
  await titled(after, `${cone.name} has no guests any more`);
  await owner.until((found) => !!window.deep(found), `${after} [data-action="back:1"]`);
  await shoot(owner, 'guests-rules-after', { show: 'chat', target: after });
  await click(`${after} [data-action=all]`);
  await owner.until(() => window.deep('slicc-confirm')?.heading === 'Put 2 rules back?');
  await shoot(owner, 'guests-rules-return', {});
  await answer('Put 2 rules back?', '[data-action]');
  await owner.until((found) => !window.deep(found), after);
  for (const path of [`/etc/sudoers.d/${cone.id}`, '/etc/sudoers.d/team'])
    assert.match(await policy(owner, path), /NOPASSWD: \/usr\/bin\/true\n$/);
  assert.deepEqual(owner.errors, []);
}

async function ownerSays(owner, text, answer) {
  await owner.evaluate((words) => {
    const { agent } = document.querySelector('slicc-app').model;
    void agent.send(agent.active(), words);
  }, text);
  await owner.until((words) => {
    const { agent } = document.querySelector('slicc-app').model;
    const id = agent.active();
    return !agent.busy(id) && JSON.stringify(agent.messages(id)).includes(words);
  }, answer);
}

test('the owner invites a guest to a live cone; the guest sees the chat from the invitation on and chats through a seat link, can’t drive the cone or reach other streams, a follower sees the seat, and Revoke ends it at once', {
  timeout: 40 * 60 * 1000,
}, async (t) => {
  const hub = await startHub();
  t.after(() => hub.close());
  const owner = await owners.page(t);
  const guest = await guests.page(t);
  await owner.init(deep);
  await owner.init(() => {
    globalThis.sliccKernelDebug = true;
  });
  await guest.init(deep);
  await owner.goto('/');
  await ready(owner);
  await owner.evaluate((url) => localStorage.setItem('slicc-os.tray-hub', url), hub.url);
  await owner.reload();
  await ready(owner);
  await guest.goto('/');
  await ready(guest);
  await Promise.all([
    agentUp(owner, { label: 'owner agent' }),
    agentUp(guest, { label: 'guest browser agent' }),
  ]);
  await listsAccount(owner, 'amazon-bedrock');
  await connectAccount(owner, 'amazon-bedrock', KEY);
  await owner.until(
    () => document.querySelector('slicc-app').model.network.status().links?.sync === 'ready'
  );

  await ownerSays(owner, EARLIER.asked, EARLIER.answer);
  const cone = await owner.evaluate(() => {
    const { agent } = document.querySelector('slicc-app').model;
    return { id: agent.active(), name: agent.list().find((a) => a.id === agent.active()).name };
  });

  await owner.evaluate(() => document.querySelector('slicc-app').show('network'));
  await owner.until(() => !!window.netPanel()?.querySelector('section[data-guests]'));
  assert.equal(
    await owner.evaluate(() => !!window.netPanel().querySelector('[data-guests-empty]')),
    true
  );
  await shoot(owner, 'guests-empty', { show: 'network', target: 'section[data-guests]' });

  await owner.evaluate(() => window.netPanel().querySelector('[data-action=invite-guest]').click());
  await owner.until(() => !!window.invite('dialog[open]'));
  await owner.until(
    () =>
      window.invite('#guest-name') === window.deep('slicc-guest-invite').shadowRoot.activeElement
  );
  await owner.insert(LABEL);
  await shoot(owner, 'guests-invite', {});
  const before = Date.now();
  await owner.evaluate(() => window.invite('[data-action=create-guest-link]').click());
  await owner.until(() => !!window.invite('dialog[data-guest-invite=link]'));
  const link = await owner.evaluate(() => window.invite('[data-copy=guest-url]').value);
  const seatAt = new URL(link);
  assert.equal(seatAt.origin, new URL(owners.url).origin);
  assert.equal(seatAt.pathname, '/');
  const hubSeat = new URLSearchParams(seatAt.hash.slice(1)).get('seat');
  assert.equal(hubSeat, `${hub.url}/join/g1`);
  assert.deepEqual(
    hub.minted.map(({ label, unitJid }) => ({ label, unitJid })),
    [{ label: LABEL, unitJid: cone.id }]
  );
  const week = 7 * 24 * 60 * 60 * 1000;
  assert.ok(Math.abs(hub.minted[0].ttlMs - week) < 5 * 60 * 1000, `ttl ${hub.minted[0].ttlMs}`);
  await shoot(owner, 'guests-invite-link', {});
  await owner.evaluate(() => window.invite('[data-action=done-guest]').click());
  await owner.until(() => !window.deep('slicc-guest-invite'));

  const [minted] = await seats(owner);
  assert.equal(minted.id, 's1');
  assert.equal(minted.label, LABEL);
  assert.equal(minted.agentId, cone.id);
  assert.equal(minted.connected, false);
  assert.ok(Math.abs(minted.expiresAt - (before + week)) < 5 * 60 * 1000);
  assert.deepEqual(
    await owner.evaluate(() =>
      [...window.netPanel().querySelectorAll('li[data-seat]')].map((row) => [
        row.dataset.seat,
        row.dataset.connected,
        row.querySelector('[data-expiry]').textContent,
      ])
    ),
    [['s1', 'false', 'Expires in 7 days']]
  );
  assert.ok(
    !(await owner.evaluate(() => JSON.stringify({ ...localStorage }))).includes('/join/g1'),
    'the owner keeps no seat link'
  );
  await ownerSays(owner, 'Welcome, Anna', 'Hello from the owner.');

  await guest.goto(`/${seatAt.hash}`);
  await guest.until(() => location.pathname === '/os/join.html' && !location.hash);
  await guest
    .within(
      10 * 60 * 1000,
      () => document.querySelector('slicc-chat')?.model?.seat?.label === 'Anna'
    )
    .catch(async (error) => {
      const state = await guest.evaluate(
        () => document.querySelector('[data-seat-state]')?.textContent
      );
      throw new Error(
        `the guest page never joined: ${error.message}\nstate: ${state}\nconsole:\n${guest.console.slice(-15).join('\n')}`
      );
    });
  assert.equal(
    await guest.evaluate(() => sessionStorage.getItem('slicc-os.seat')),
    `${hub.url}/join/g1`
  );
  await owner.until(
    () => document.querySelector('slicc-app').model.guests.list()[0]?.connected === true
  );
  await guest.until(() => {
    const chat = document.querySelector('slicc-chat');
    const { agent } = chat.model;
    const welcome = agent.messages(agent.active()).find((m) => m.text === 'Welcome, Anna');
    return (
      welcome &&
      chat.shadowRoot.querySelector(`swc-conversation-turn[data-id="${welcome.id}"] .who`)
        ?.textContent === 'From the host'
    );
  });
  await guest.until(() => {
    const { agent } = document.querySelector('slicc-chat').model;
    return JSON.stringify(agent.messages(agent.active())).includes('Hello from the owner.');
  });
  await guestSeesFromInvitation(guest);
  assert.deepEqual(
    await guest.evaluate(() => {
      const { model } = document.querySelector('slicc-chat');
      return {
        updates: typeof model.updates,
        developer: localStorage.getItem('slicc-os.developer'),
        beta: localStorage.getItem('slicc-os.beta'),
      };
    }),
    { updates: 'undefined', developer: null, beta: null },
    'a guest has no updates port, so it can’t turn on developer mode or install a beta'
  );
  assert.equal(
    await guest.evaluate(() => {
      const text = (root) =>
        [...root.querySelectorAll('*')]
          .map((element) => `${element.shadowRoot ? text(element.shadowRoot) : ''}`)
          .join(' ') + root.textContent;
      return /amazon-bedrock|us\.anthropic/.test(
        text(document.querySelector('slicc-chat').shadowRoot)
      );
    }),
    false,
    'the guest page shows the raw model id'
  );
  await owner.until(
    () => window.netPanel()?.querySelector('li[data-seat="s1"]')?.dataset.connected === 'true'
  );
  await shoot(owner, 'guests-connected', { show: 'network', target: 'section[data-guests]' });

  await guest.evaluate(() => {
    const { agent } = document.querySelector('slicc-chat').model;
    return agent.send(agent.active(), 'Hello from Anna');
  });
  const review = await owner.within(60000, () =>
    document
      .querySelector('slicc-app')
      .model.approvals.list()
      .find((item) => item.kind === 'guest-message')
  );
  assert.ok(!asked.some((body) => body.includes('Hello from Anna')), 'sent before the review');
  await owner.evaluate(
    (id) => document.querySelector('slicc-app').model.approvals.decide(id, 'once'),
    review.id
  );
  await guest.until(() => {
    const { agent } = document.querySelector('slicc-chat').model;
    return JSON.stringify(agent.messages(agent.active())).includes('Nice to meet you, Anna.');
  });
  const delivered = asked.find((body) => body.includes('Hello from Anna'));
  assert.match(delivered, /A guest message from \\"Anna\\"/);
  assert.match(await transcript(owner), /Hello from Anna/);

  await guest.evaluate(() => {
    const { agent } = document.querySelector('slicc-chat').model;
    return agent.send(agent.active(), 'Leave a job');
  });
  const jobMessage = await owner.within(60000, () =>
    document
      .querySelector('slicc-app')
      .model.approvals.list()
      .find((item) => item.kind === 'guest-message')
  );
  await owner.evaluate(
    (id) => document.querySelector('slicc-app').model.approvals.decide(id, 'once'),
    jobMessage.id
  );
  const jobTool = await owner.within(120000, () =>
    document
      .querySelector('slicc-app')
      .model.approvals.list()
      .find((item) => item.kind === 'guest-tool')
  );
  await owner.evaluate(
    (id) => document.querySelector('slicc-app').model.approvals.decide(id, 'once'),
    jobTool.id
  );
  await guest.until(() => {
    const { agent } = document.querySelector('slicc-chat').model;
    return JSON.stringify(agent.messages(agent.active())).includes('Job left.');
  });
  const tagged = await owner.within(60000, async () => {
    const client = await globalThis.sliccKernelClient();
    try {
      const { stdout } = await client.run(['cat', '/var/spool/cron/tags'], { cwd: '/' });
      return /slicc-taint:/.test(stdout) ? stdout : null;
    } catch {
      return null;
    } finally {
      await client.close?.();
    }
  });
  assert.match(tagged, /slicc-taint:/, 'the guest’s background job left an untainted cron line');
  await shootGuest(guest, 'guest-chat');

  const { probe, coneState, agentsBefore } = await guestProbes({ guest, hubSeat, owner });
  await ownerSteers({ agentsBefore, cone, coneState, guest, owner, probe });
  await guest.until(() => {
    const { agent } = document.querySelector('slicc-chat').model;
    return JSON.stringify(agent.messages(agent.active())).includes('seen-42');
  });
  await guestSeesFromInvitation(guest);

  await guestRules({ cone, guest, owner });

  const { follower, closedIn } = await guestFollows({ guest, hub, minted, owner, probe });

  await revokeSeats({ closedIn, cone, follower, guest, hub, owner, probe, seatAt, t });
  await guestSudo({ cone, guest, owner });
  await rulesAfter({ cone, owner });
});
