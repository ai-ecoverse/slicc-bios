import assert from 'node:assert/strict';
import { test } from 'node:test';
import catalog from '@ai-ecoverse/slicc-browsers/catalog.json' with { type: 'json' };
import { CHANNEL, relayed } from '../../src/seed/adobe.js';
import { relay } from '../../src/seed/callback.js';
import { enter } from '../../src/seed/entry.js';
import { HUB_KEY, serveHubBase } from '../../src/seed/serve-hub.js';
import { notSevenText, refusesBoot, sevenHost } from '../../src/seed/seven-host.js';
import { AGENT, agentRefused, MCP_CALLBACK } from '../../src/sw/seven-agent.js';
import {
  ELSEWHERE,
  HOME,
  LABELS,
  LISTED,
  load,
  memory,
  module,
  PILOT,
  page,
  place,
  refusal,
  SEVEN,
  STOP,
  STORED,
  seen,
  started,
} from './seven-host-sites-fixture.mjs';

function callbackPage(href) {
  const msg = { textContent: 'Returning to SLICC…' };
  const opened = [];
  const posted = [];
  const location = new URL(href);
  const doc = page();
  doc.getElementById = (id) => (id === 'msg' ? msg : null);
  return {
    msg,
    opened,
    posted,
    doc,
    page: {
      location,
      history: { replaceState() {} },
      document: doc,
      close() {},
      listen(name) {
        opened.push(name);
        return { postMessage: (data) => posted.push(data), close() {} };
      },
      taken: `${location.origin}/auth/callback?nonce=n1#access_token=t0k3n&expires_in=60`,
    },
  };
}

function boot(href) {
  const calls = [];
  const doc = page();
  const called =
    (name, value) =>
    (...args) => {
      calls.push(name);
      return value?.(...args);
    };
  return started
    .start({
      at: new URL(href),
      doc,
      worker: () => true,
      storage: () => memory(),
      go: called('go'),
      target: called('target', async () => 'https://bios.test/'),
      seat: called('seat', () => null),
      handoff: async () => ({
        clearHandOff: called('clearHandOff'),
        dropped: called('dropped', () => null),
        droppedLine: () => '',
      }),
      follow: called('follow', async () => ({ takeFollow: () => true })),
      follower: called('follower', async () => {}),
      os: called('os', async () => {}),
      fail: called('fail'),
      check: called('check', async () => null),
    })
    .then(() => ({ calls, shown: doc.shown() }));
}

test('callback.js (the sign-in callback) on lease-pilot.sliccy.ai or an excluded label hands no grant over and shows the refusal; on seven it still does', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const href of PILOT) {
    const {
      doc,
      opened,
      posted,
      page: at,
    } = callbackPage(`${href.replace(/os\/$/, '')}auth/callback`);
    relay(at);
    assert.deepEqual([opened, posted], [[], []], href);
    assert.deepEqual(doc.shown(), refusal(at.location.origin), href);
  }
  for (const href of [...SEVEN, ...ELSEWHERE]) {
    const {
      msg,
      opened,
      posted,
      page: at,
    } = callbackPage(`${href.replace(/os\/$/, '')}auth/callback`);
    relay(at);
    assert.deepEqual(opened, [CHANNEL], href);
    assert.equal(posted.length, 1, href);
    assert.equal(posted[0].nonce, 'n1', href);
    assert.equal(msg.textContent, 'Signed in. You can close this window.', href);
  }
});

test('the pinned catalog excludes vault, vault-preview, get, mcpcat, echo, lease-pilot and every vault-* label from seven', () => {
  for (const label of LISTED) assert.ok(catalog.seven.excludedLabels.includes(label), label);
  assert.ok(catalog.seven.excludedLabelPrefixes.includes('vault-'));
});

for (const [name, label] of LABELS) {
  test(`${name}.sliccy.ai is not seven at any site, and every os/ entry refuses there`, async () => {
    const hosts = [
      `https://${label}.sliccy.ai/os/`,
      `https://${label.toUpperCase()}.SLICCY.AI/os/`,
      `https://${label}.sliccy.ai./os/`,
      `https://${label}.sliccy.ai:8443/os/`,
      `https://a.${label}.sliccy.ai/os/`,
    ];
    for (const href of hosts) {
      const at = new URL(href);
      const { protocol, hostname, origin } = at;
      assert.equal(sevenHost(at), false, href);
      assert.equal(refusesBoot(at), true, href);
      assert.equal(relayed(origin), false, href);
      assert.equal(serveHubBase({ protocol, hostname, home: HOME, storage: memory() }), null);
      assert.equal(
        serveHubBase({ protocol, hostname, home: HOME, storage: memory({ [HUB_KEY]: STORED }) }),
        STORED
      );

      place(href);
      assert.equal(await load('os.js'), notSevenText(origin), `os.js on ${href}`);
      assert.deepEqual([document.shown(), seen], [refusal(origin), {}], `os.js on ${href}`);
      place(href);
      assert.equal(await load('os.js', '&refusal=off'), STOP, href);
      assert.deepEqual([seen.hub, seen.base], [null, null], `os.js hubs on ${href}`);

      place(href);
      assert.equal(await load('follower.js'), null, `follower.js on ${href}`);
      assert.deepEqual([document.shown(), seen], [refusal(origin), {}], `follower.js on ${href}`);
      assert.equal(module.proxied(at), null, `proxied() on ${href}`);

      place(`${href}join.html`);
      assert.equal(await load('join.js'), null, `join.js on ${href}`);
      assert.deepEqual(document.shown(), refusal(origin), `join.js on ${href}`);
      assert.equal('origin' in seen, false, `join.js on ${href}`);
      place(`${href}join.html`);
      assert.equal(await load('join.js', '&refusal=off'), STOP, href);
      assert.equal(seen.origin, null, `join.js hub on ${href}`);

      assert.deepEqual(await boot(href), { calls: [], shown: refusal(origin) });

      const callback = callbackPage(`${origin}/auth/callback`);
      relay(callback.page);
      assert.deepEqual([callback.opened, callback.posted], [[], []], `callback on ${href}`);
      assert.deepEqual(callback.doc.shown(), refusal(origin), `callback on ${href}`);

      for (const asked of [
        MCP_CALLBACK,
        `${AGENT}node_modules/@ai-ecoverse/slicc-agent/dist/oauth/mcp-callback.html`,
      ])
        assert.equal(
          (await agentRefused(asked, at, () => catalog.seven))?.status,
          403,
          `${asked} on ${href}`
        );

      const wrapped = page();
      let opened = false;
      await enter(
        async () => {
          opened = true;
        },
        { at, doc: wrapped }
      );
      assert.deepEqual([opened, wrapped.shown()], [false, refusal(origin)], `wrapper on ${href}`);
    }
  });
}
