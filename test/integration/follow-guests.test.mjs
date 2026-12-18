import assert from 'node:assert/strict';
import { test } from 'node:test';
import { agentUp, connectAccount, listsAccount, ready } from './bios.mjs';
import { startHub } from './fake-hub.mjs';
import {
  asked,
  deep,
  guestFollows,
  guestProbes,
  guestSaid,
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

test('the owner invites a guest to a live cone; the guest chats through a seat link, can’t drive the cone or reach other streams, a follower sees the seat, and Revoke ends it at once', {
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

  await owner.evaluate(() => {
    const { agent } = document.querySelector('slicc-app').model;
    void agent.send(agent.active(), 'Welcome, Anna');
  });
  await owner.until(() => {
    const { agent } = document.querySelector('slicc-app').model;
    return JSON.stringify(agent.messages(agent.active())).includes('Hello from the owner.');
  });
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
  assert.match(await guestSaid(guest), /Hello from the owner\./);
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

  const { follower, closedIn } = await guestFollows({ guest, hub, minted, owner, probe });

  await revokeSeats({ closedIn, cone, follower, guest, hub, owner, probe, seatAt, t });
});
