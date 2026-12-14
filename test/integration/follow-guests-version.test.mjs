import assert from 'node:assert/strict';
import { test } from 'node:test';
import { agentUp, ready } from './bios.mjs';
import { startHub } from './fake-hub.mjs';
import {
  fixture,
  followers,
  owners,
  PINNED,
  receipts,
  SENTENCE,
} from './follow-version-fixture.mjs';

const EIGHT = '8.13.0';
const LABEL = 'Anna';
const REFUSED = 'This guest link isn’t valid any more.';
const CONNECTING = 'Connecting to the host…';

function deep() {
  window.deep = (...path) => {
    const find = (root, selector) => {
      const found = root.querySelector(selector);
      if (found) return found;
      for (const element of root.querySelectorAll('*')) {
        const inner = element.shadowRoot && find(element.shadowRoot, selector);
        if (inner) return inner;
      }
      return null;
    };
    let node = document;
    for (const selector of path) {
      node = find(node.shadowRoot ?? node, selector);
      if (!node) return null;
    }
    return node;
  };
  window.netPanel = () =>
    window.deep('slicc-dock')?.content?.('network')?.shadowRoot ??
    window.deep('slicc-network')?.shadowRoot ??
    null;
  window.invite = (selector) =>
    window.deep('slicc-guest-invite')?.shadowRoot?.querySelector(selector);
}

const installed = (page) =>
  page.evaluate(async () => {
    let dir = await navigator.storage.getDirectory();
    for (const part of ['opt', 'agent', 'node_modules', '@ai-ecoverse', 'slicc-agent'])
      dir = await dir.getDirectoryHandle(part);
    return JSON.parse(await (await (await dir.getFileHandle('package.json')).getFile()).text())
      .version;
  });

const seatPage = (page) =>
  page.evaluate(() => {
    const state = document.querySelector('[data-seat-state]');
    const chat = document.querySelector('slicc-chat');
    return {
      said: state && !state.hidden ? state.textContent : null,
      chat: chat ? !chat.hidden : null,
      seated: chat?.model?.seat?.label ?? null,
      kept: sessionStorage.getItem('slicc-os.seat'),
    };
  });

test('a guest on the pinned 10.x agent who opens a seat link of a SLICC on the genuine 8.13.0 agent sees the agent’s EVERSION sentence, gets no chat and no seat, and its page forgets the link and dials the hub no more, so a reload only says the link isn’t valid any more', {
  timeout: 40 * 60 * 1000,
}, async (t) => {
  const hub = await startHub();
  t.after(() => hub.close());
  const owner = await owners.page(t);
  const guest = await followers.page(t);
  for (const [path, body] of Object.entries(fixture(EIGHT))) owners.overrides.set(path, body);
  await owner.init(deep);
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
  assert.equal(await installed(owner), EIGHT);
  assert.equal(await installed(guest), PINNED);
  assert.deepEqual((await receipts(owner)).marker, { durableSchema: 2, agent: EIGHT });
  await owner.until(
    () => document.querySelector('slicc-app').model.network.status().links?.sync === 'ready'
  );

  await owner.evaluate(() => document.querySelector('slicc-app').show('network'));
  await owner.until(() => !!window.netPanel()?.querySelector('[data-action=invite-guest]'));
  await owner.evaluate(() => window.netPanel().querySelector('[data-action=invite-guest]').click());
  await owner.until(() => !!window.invite('dialog[open]'));
  await owner.until(
    () =>
      window.invite('#guest-name') === window.deep('slicc-guest-invite').shadowRoot.activeElement
  );
  await owner.insert(LABEL);
  await owner.evaluate(() => window.invite('[data-action=create-guest-link]').click());
  await owner.until(() => !!window.invite('dialog[data-guest-invite=link]'));
  const link = await owner.evaluate(() => window.invite('[data-copy=guest-url]').value);
  await owner.evaluate(() => window.invite('[data-action=done-guest]').click());
  await owner.until(() => !window.deep('slicc-guest-invite'));
  const seatAt = new URL(link);
  const hubSeat = new URLSearchParams(seatAt.hash.slice(1)).get('seat');
  assert.equal(hubSeat, `${hub.url}/join/g1`);
  const tray = hub.seats.get('g1').tray;

  await guest.goto(`/${seatAt.hash}`);
  await guest.until(() => location.pathname === '/os/join.html' && !location.hash);
  const ended = await guest
    .within(
      10 * 60 * 1000,
      (connecting) => {
        const state = document.querySelector('[data-seat-state]');
        const chat = document.querySelector('slicc-chat');
        if (chat && !chat.hidden) return { said: null, chat: true };
        const said = state && !state.hidden ? state.textContent : '';
        return said && said !== connecting ? { said, chat: false } : null;
      },
      CONNECTING
    )
    .catch(async (error) => {
      throw new Error(
        `the guest page neither joined nor ended: ${error.message}\npage: ${JSON.stringify(await seatPage(guest))}\nconsole:\n${guest.console.slice(-15).join('\n')}`
      );
    });
  assert.equal(ended.chat, false, 'the 10.x guest joined the 8.x owner’s seat');
  assert.match(ended.said, SENTENCE);
  assert.deepEqual(await seatPage(guest), {
    said: ended.said,
    chat: false,
    seated: null,
    kept: null,
  });
  const dialed = hub.dials[tray] ?? 0;
  assert.ok(dialed >= 1, `the guest never dialled the hub: ${JSON.stringify(hub.dials)}`);
  await owner
    .within(60000, () => {
      const [seat] = document.querySelector('slicc-app').model.guests?.list() ?? [];
      return seat && seat.connected === false ? seat : null;
    })
    .catch(async (error) => {
      throw new Error(
        `the owner still shows the seat connected: ${error.message}\n${JSON.stringify(await owner.evaluate(() => document.querySelector('slicc-app').model.guests?.list()))}`
      );
    });

  await guest.reload();
  await guest.within(
    60000,
    (text) => document.querySelector('[data-seat-state]')?.textContent === text,
    REFUSED
  );
  assert.deepEqual(await seatPage(guest), { said: REFUSED, chat: false, seated: null, kept: null });
  assert.equal(hub.dials[tray] ?? 0, dialed, 'the guest dialled the hub again');
});
