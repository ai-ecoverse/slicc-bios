import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { agentUp, ready } from './bios.mjs';
import { launch } from './chrome.mjs';
import { leader, startHub } from './fake-hub.mjs';

const TRYING = 'Couldn’t connect to the host. Trying again…';
const CONNECTING = 'Connecting to the host…';

const chrome = await launch({ agent: true, tools: false, timeout: 60000 });
after(() => chrome.close());

const shown = (page) =>
  page.evaluate(() => ({
    said: document.querySelector('[data-seat-state]')?.textContent,
    offered: document.querySelector('[data-seat-again]')?.checkVisibility() ?? null,
    kept: sessionStorage.getItem('slicc-os.seat'),
  }));

test('a guest whose connection is cut while the page joins keeps the link: the page connects again by itself, and Try again starts over', {
  timeout: 20 * 60 * 1000,
}, async (t) => {
  const hub = await startHub();
  t.after(() => hub.close());
  const guest = await chrome.page(t);
  await guest.goto('/');
  await ready(guest);
  await agentUp(guest);
  chrome.overrides.set('/owner.html', '<!doctype html><title>owner</title>');
  const owner = await guest.tab();
  await owner.goto('/owner.html');
  await owner.evaluate(leader, hub.url);
  const minted = await fetch(`${hub.url}/api/tray/t1/biscotto`, {
    method: 'POST',
    headers: { authorization: 'Bearer c1', 'content-type': 'application/json' },
    body: JSON.stringify({ label: 'Anna', unitJid: 'cone' }),
  });
  const { url } = await minted.json();
  await guest.send('Page.bringToFront');
  await guest.goto(`/#${new URLSearchParams({ seat: url })}`);

  const opens = (count) =>
    owner
      .within(
        3 * 60 * 1000,
        (count) => globalThis.fakeLeader.opens.filter(({ kind }) => kind === 'pi').length >= count,
        count
      )
      .catch(async (error) => {
        throw new Error(
          `the guest never asked ${count} times: ${error.message}\n${JSON.stringify(await shown(guest))}`
        );
      });
  await opens(1);
  await owner.evaluate(() => globalThis.fakeLeaderClose());
  await opens(2);
  assert.deepEqual(await shown(guest), { said: TRYING, offered: true, kept: url });
  for (const value of ['light', 'dark']) {
    await guest.send('Emulation.setEmulatedMedia', {
      features: [{ name: 'prefers-color-scheme', value }],
    });
    await guest.screenshot(new URL(`guest-try-again-${value}.png`, guest.dir));
  }

  const again = await guest.evaluate(() => {
    const { x, y, width, height } = document
      .querySelector('[data-seat-again] swc-button')
      .getBoundingClientRect();
    return { x: x + width / 2, y: y + height / 2 };
  });
  for (const type of ['mousePressed', 'mouseReleased'])
    await guest.send('Input.dispatchMouseEvent', { type, ...again, button: 'left', clickCount: 1 });
  await guest.until(
    (text) =>
      document.querySelector('[data-seat-state]').textContent === text &&
      document.querySelector('[data-seat-again]').hidden,
    CONNECTING
  );
  await opens(3);
  assert.equal((await shown(guest)).kept, url);
  assert.deepEqual(guest.errors, []);
});
