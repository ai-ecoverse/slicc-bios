import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createExitRouter, DIRECT } from '../../src/seed/exits.js';
import { linkExit } from '../../src/seed/link.js';
import { EXTENSION_HEADER_HINT, refusal } from '../../src/seed/transport.js';

const TARGET = 'https://route.example.test/path';
const ordinary = { method: 'GET', url: TARGET, headers: [['X-Probe', 'inert']] };
const forbidden = { ...ordinary, headers: [...ordinary.headers, ['DNT', '1']] };

function route() {
  const sent = [];
  const refused = refusal(TARGET, ['dnt'], 'slicc-extension', EXTENSION_HEADER_HINT);
  const answered = { status: 204, statusText: 'No Content', headers: [], url: TARGET, body: null };
  return {
    sent,
    refused,
    answered,
    transport: {
      traits: {},
      async fetch(request) {
        sent.push(request);
        if (request.headers.some(([name]) => name === 'DNT')) throw refused;
        return answered;
      },
    },
  };
}

function link({ automatic, offers }) {
  const opened = [];
  const peer = { routes: { exit: offers } };
  const exit = linkExit(
    {
      peer: () => peer,
      closed: () => false,
      caps: () => ['net', 'http'],
      open: async (meta) => {
        opened.push(meta);
        throw new Error('the inert link was opened');
      },
    },
    { id: 'link:inert', address: () => '100.64.0.9', label: () => 'inert', automatic }
  );
  return { exit, opened, peer };
}

for (const [what, automatic, offers, chosen, select] of [
  [
    'Directly is chosen while an automatic link offers itself as the exit',
    true,
    true,
    DIRECT,
    (router) => router.choose(null),
  ],
  [
    'a remote link offers itself as the exit but is not chosen',
    false,
    true,
    null,
    (router, made) => router.choose(made.exit.id),
  ],
  [
    'an automatic link does not offer itself as the exit',
    true,
    false,
    null,
    (router, made) => {
      made.peer.routes.exit = true;
      router.sync();
    },
  ],
]) {
  test(`when ${what}, the route's forbidden-header refusal reaches the caller unchanged, nothing else is tried, and an ordinary request keeps the route`, async () => {
    const base = route();
    const made = link({ automatic, offers });
    const router = createExitRouter();
    router.add(made.exit);
    router.choose(chosen);
    const transport = router.transport(base.transport);
    assert.equal(made.exit.active(), true);
    assert.equal(router.defaultExit(), null);

    await assert.rejects(transport.fetch(forbidden), (error) => {
      assert.equal(error, base.refused);
      return true;
    });
    assert.deepEqual(base.sent, [forbidden]);
    assert.deepEqual(made.opened, []);

    assert.equal(await transport.fetch(ordinary), base.answered);
    assert.deepEqual(base.sent, [forbidden, ordinary]);
    assert.deepEqual(made.opened, []);

    select(router, made);
    assert.equal(router.defaultExit(), made.exit);
    await assert.rejects(transport.fetch(ordinary), { message: 'the inert link was opened' });
    assert.deepEqual(made.opened, [{ kind: 'http' }]);
    assert.deepEqual(base.sent, [forbidden, ordinary]);
  });
}
