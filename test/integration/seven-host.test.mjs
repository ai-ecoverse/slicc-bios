import assert from 'node:assert/strict';
import { test } from 'node:test';
import catalog from '@ai-ecoverse/slicc-browsers/catalog.json' with { type: 'json' };
import { relayed } from '../../src/seed/adobe.js';
import { HUB_KEY, serveHubBase } from '../../src/seed/serve-hub.js';
import { refusesBoot, sevenHost } from '../../src/seed/seven-host.js';
import {
  AGENT,
  AGENT_REFUSED,
  agentRefused,
  MCP_CALLBACK,
  POLICY_UNAVAILABLE,
} from '../../src/sw/seven-agent.js';
import {
  AGENT_CALLBACK,
  APEX,
  at,
  ELSEWHERE,
  EXCLUDED,
  PILOT,
  PLAIN,
  SEVEN,
} from './seven-host-fixture.mjs';

const HOME = 'https://home.test';

const STORED = 'https://hub.test';

const named = (href) => ({ protocol: 'https:', hostname: new URL(href).hostname.toUpperCase() });

function storage(stored) {
  return { getItem: (key) => (key === HUB_KEY ? stored : null) };
}

test('sevenHost: lease-pilot.sliccy.ai and every name under it, in any case, with trailing dots and on any port, is not seven', () => {
  for (const href of PILOT) {
    assert.equal(sevenHost(at(href)), false, href);
    assert.equal(sevenHost(named(href)), false, `${href} upper-cased`);
    assert.equal(sevenHost({ protocol: 'https:', hostname: `${at(href).hostname}.` }), false);
  }
});

test('sevenHost: every label and prefix the pinned catalog excludes, and every name under one, is not seven', () => {
  assert.ok(catalog.seven.excludedLabels.includes('lease-pilot'));
  for (const href of EXCLUDED) assert.equal(sevenHost(at(href)), false, href);
});

test('sevenHost: seven, www, previews, deeper names and lookalikes of the excluded labels stay seven', () => {
  for (const href of SEVEN) {
    assert.equal(sevenHost(at(href)), true, href);
    assert.equal(sevenHost(named(href)), true, `${href} upper-cased`);
    assert.equal(sevenHost({ protocol: 'https:', hostname: `${at(href).hostname}.` }), true);
  }
});

test('sevenHost: a host off sliccy.ai, and the bare sliccy.ai, is not seven', () => {
  for (const href of [...APEX, ...ELSEWHERE]) assert.equal(sevenHost(at(href)), false, href);
  for (const place of [{}, { protocol: 'https:' }, { protocol: 'https:', hostname: null }])
    assert.equal(sevenHost(place), false, JSON.stringify(place));
  assert.equal(sevenHost(), false);
});

test('sevenHost: no sliccy.ai host is seven over http:, or any scheme but https:', () => {
  for (const href of [...PLAIN, ...SEVEN.map((href) => href.replace('https:', 'http:'))])
    assert.equal(sevenHost(at(href)), false, href);
  for (const protocol of ['http:', 'wss:', 'ws:', 'ftp:', 'HTTPS:', '', undefined])
    assert.equal(sevenHost({ protocol, hostname: 'seven.sliccy.ai' }), false, String(protocol));
});

test('sevenHost: empty labels immediately under sliccy.ai refuse', () => {
  for (const hostname of [
    '.sliccy.ai',
    '..sliccy.ai',
    'leading..sliccy.ai',
    '.leading..sliccy.ai.',
  ]) {
    const place = { protocol: 'https:', hostname };
    assert.equal(sevenHost(place), false, hostname);
    assert.equal(refusesBoot(place), true, hostname);
  }
});

test('refusesBoot: an excluded label, a name under one, the bare sliccy.ai and any http: sliccy.ai host refuse; seven, previews and hosts off sliccy.ai boot', () => {
  for (const href of [...PILOT, ...EXCLUDED, ...PLAIN, ...APEX, 'http://sliccy.ai./'])
    assert.equal(refusesBoot(at(href)), true, href);
  for (const href of [...SEVEN, ...ELSEWHERE]) assert.equal(refusesBoot(at(href)), false, href);
  for (const place of [{}, { protocol: 'https:', hostname: '' }])
    assert.equal(refusesBoot(place), false);
  assert.equal(refusesBoot(), false);
});

test('adobe relayed(): the IMS relay never gets lease-pilot.sliccy.ai or an excluded label, and keeps seven and previews but not www', () => {
  for (const href of [...PILOT, ...EXCLUDED, ...PLAIN]) {
    assert.equal(relayed(at(href).origin), false, href);
    assert.equal(relayed(href.replace(/\/$/, '')), false, href);
  }
  for (const origin of [
    'https://seven.sliccy.ai',
    'https://bb-x.sliccy.ai',
    'https://lease-pilot-x.sliccy.ai',
  ])
    assert.equal(relayed(origin), true, origin);
  for (const origin of [
    'https://www.sliccy.ai',
    'https://a.seven.sliccy.ai',
    'https://seven.sliccy.ai:8443',
    'https://sliccy.ai',
    'http://127.0.0.1:8080',
    undefined,
    null,
    'null',
  ])
    assert.equal(relayed(origin), false, String(origin));
});

test('serveHubBase(): lease-pilot.sliccy.ai and excluded labels use the stored serve hub or none, never their own origin', () => {
  for (const href of [...PILOT, ...EXCLUDED, ...PLAIN]) {
    const { protocol, hostname } = at(href);
    assert.equal(
      serveHubBase({ protocol, hostname, home: HOME, storage: storage(null) }),
      null,
      href
    );
    assert.equal(
      serveHubBase({ protocol, hostname, home: HOME, storage: storage(`${STORED}/`) }),
      STORED,
      href
    );
  }
  for (const href of SEVEN) {
    const { protocol, hostname } = at(href);
    assert.equal(
      serveHubBase({ protocol, hostname, home: HOME, storage: storage(STORED) }),
      HOME,
      href
    );
  }
});

test('the service worker serves nothing from the agent on lease-pilot.sliccy.ai or an excluded label: not /oauth/mcp-callback and not the callback page by its own path', async () => {
  for (const href of [...PILOT, ...EXCLUDED, ...APEX, ...PLAIN]) {
    for (const path of [MCP_CALLBACK, AGENT_CALLBACK, `${AGENT}x.js`]) {
      assert.deepEqual(
        await agentRefused(path, at(href), () => catalog.seven),
        {
          status: 403,
          text: AGENT_REFUSED,
        },
        href
      );
    }
    assert.equal(await agentRefused('/os/', at(href), () => catalog.seven), null, href);
  }
  assert.match(AGENT_REFUSED, /^sw: /);
});

test('the service worker still serves the agent on seven, www, previews and hosts off sliccy.ai, and reads no policy off sliccy.ai', async () => {
  for (const href of SEVEN) {
    assert.equal(await agentRefused(MCP_CALLBACK, at(href), () => catalog.seven), null, href);
    assert.equal(await agentRefused(AGENT_CALLBACK, at(href), () => catalog.seven), null, href);
  }
  for (const href of ELSEWHERE) {
    const unread = () => {
      throw new Error('read the policy');
    };
    assert.equal(await agentRefused(MCP_CALLBACK, at(href), unread), null, href);
    assert.equal(await agentRefused(AGENT_CALLBACK, at(href), unread), null, href);
  }
});

test('the service worker fails closed on sliccy.ai when it can’t read the policy', async () => {
  const unreadable = () => Promise.reject(new Error('NotFoundError'));
  for (const href of [
    'https://seven.sliccy.ai/',
    'https://bb-x.sliccy.ai/',
    'https://lease-pilot.sliccy.ai/',
  ]) {
    for (const path of [MCP_CALLBACK, AGENT_CALLBACK]) {
      assert.deepEqual(
        await agentRefused(path, at(href), unreadable),
        {
          status: 503,
          text: POLICY_UNAVAILABLE,
        },
        href
      );
    }
  }
});
