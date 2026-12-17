import assert from 'node:assert/strict';
import { test } from 'node:test';
import { HUB_KEY } from '../../src/seed/serve-hub.js';
import { notSevenText } from '../../src/seed/seven-host.js';
import { TRAY_HUB_KEY } from '../../src/seed/tray.js';
import {
  ELSEWHERE,
  HOME,
  load,
  module,
  PILOT,
  place,
  refusal,
  SEVEN,
  STOP,
  STORED,
  seen,
} from './seven-host-sites-fixture.mjs';

test('os.js tray leader: lease-pilot.sliccy.ai and the excluded labels lead no tray through their own origin, only the stored tray hub', async () => {
  for (const href of [...PILOT, ...ELSEWHERE]) {
    place(href);
    assert.equal(await load('os.js', '&refusal=off'), STOP, href);
    assert.equal(seen.hub, null, href);
    place(href, { [TRAY_HUB_KEY]: STORED });
    assert.equal(await load('os.js', '&refusal=off'), STOP, href);
    assert.equal(seen.hub, STORED, href);
  }
});

test('os.js tray leader: seven, www, previews and their lookalikes still lead the tray through their own origin', async () => {
  for (const href of SEVEN) {
    place(href, { [TRAY_HUB_KEY]: STORED });
    assert.equal(await load('os.js'), STOP, href);
    assert.equal(seen.hub, HOME, href);
  }
});

test('os.js serve hub: lease-pilot.sliccy.ai and the excluded labels publish previews only through a stored serve hub; seven and previews through their own origin', async () => {
  for (const href of [...PILOT, ...ELSEWHERE]) {
    place(href);
    assert.equal(await load('os.js', '&refusal=off'), STOP, href);
    assert.equal(seen.base, null, href);
    place(href, { [HUB_KEY]: STORED });
    assert.equal(await load('os.js', '&refusal=off'), STOP, href);
    assert.equal(seen.base, STORED, href);
  }
  for (const href of SEVEN) {
    place(href, { [HUB_KEY]: STORED });
    assert.equal(await load('os.js'), STOP, href);
    assert.equal(seen.base, HOME, href);
  }
});

test('follower.js proxied(): a follower on lease-pilot.sliccy.ai or an excluded label calls the hub itself, not through its own origin', async () => {
  place('https://seven.sliccy.ai/os/');
  assert.equal(await load('follower.js'), null);
  const { proxied } = module;
  for (const href of [...PILOT, ...ELSEWHERE]) assert.equal(proxied(new URL(href)), null, href);
  for (const href of PILOT.filter((href) => href.startsWith('https:'))) {
    const { hostname } = new URL(href);
    for (const name of [hostname.toUpperCase(), `${hostname}.`])
      assert.equal(proxied({ protocol: 'https:', hostname: name }), null, name);
  }
  for (const href of SEVEN) assert.equal(proxied(new URL(href)), HOME, href);
});

test('join.js: a guest link on lease-pilot.sliccy.ai or an excluded label shows the refusal and builds no hub client', async () => {
  for (const href of PILOT) {
    place(`${href}join.html`);
    assert.equal(await load('join.js'), null, href);
    assert.deepEqual(document.shown(), refusal(new URL(href).origin), href);
    assert.equal('origin' in seen, false, href);
  }
  for (const href of [...SEVEN, ...ELSEWHERE]) {
    place(`${href}join.html`);
    assert.equal(await load('join.js'), STOP, href);
  }
});

test('join.js hub origin: past the refusal, lease-pilot.sliccy.ai and the excluded labels call the hub itself; seven and previews go through their own origin', async () => {
  for (const href of [...PILOT, ...ELSEWHERE]) {
    place(`${href}join.html`);
    assert.equal(await load('join.js', '&refusal=off'), STOP, href);
    assert.equal(seen.origin, null, href);
  }
  for (const href of SEVEN) {
    place(`${href}join.html`);
    assert.equal(await load('join.js', '&refusal=off'), STOP, href);
    assert.equal(seen.origin, HOME, href);
  }
});

test('os.js loaded straight on lease-pilot.sliccy.ai or an excluded label shows the refusal, throws it and calls nothing it imports', async () => {
  for (const href of PILOT) {
    place(href, { [TRAY_HUB_KEY]: STORED, [HUB_KEY]: STORED });
    assert.equal(await load('os.js'), notSevenText(new URL(href).origin), href);
    assert.deepEqual(document.shown(), refusal(new URL(href).origin), href);
    assert.deepEqual(seen, {}, href);
  }
  for (const href of [...SEVEN, ...ELSEWHERE]) {
    place(href);
    assert.equal(await load('os.js'), STOP, href);
    assert.equal(document.shown(), null, href);
    assert.ok(seen.called > 0, href);
  }
});

test('follower.js loaded straight on lease-pilot.sliccy.ai or an excluded label shows the refusal and never reads the follow link', async () => {
  for (const href of PILOT) {
    place(`${href}#follow=${encodeURIComponent(`${STORED}/join/j1`)}`);
    assert.equal(await load('follower.js'), null, href);
    assert.deepEqual(document.shown(), refusal(new URL(href).origin), href);
    assert.deepEqual(seen, {}, href);
  }
  for (const href of [...SEVEN, ...ELSEWHERE]) {
    place(href);
    assert.equal(await load('follower.js'), null, href);
    assert.equal(document.shown(), null, href);
    assert.equal(seen.took, true, href);
  }
});
