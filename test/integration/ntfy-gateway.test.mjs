import assert from 'node:assert/strict';
import { test } from 'node:test';
import { NTFY, SCOPES } from '../../src/seed/ntfy.js';
import { storage } from './full-storage-security-fixture.mjs';
import {
  gatewayCalls,
  gatewayOf,
  hooksOf,
  opened,
  ROOT,
  SCOOP,
  seven,
} from './ntfy-gateway-fixture.mjs';

test('the first ntfy request claims a gateway home with the led tray’s controller token and mints the caller’s token; later ones reuse both, after a reload too', async (t) => {
  const kept = storage();
  const shared = await gatewayOf(t);
  const first = await seven(t, { kept, shared });
  const given = opened(await first.ask({ op: 'ntfy' }));
  assert.equal(given.host, NTFY);
  assert.equal(given.member, 'kernel:cone');
  assert.match(given.token, /^tk_[a-z0-9]{29}$/);
  assert.deepEqual(shared.gateway.claims, ['t1.controller-secret-1']);
  const [home] = shared.gateway.homes.values();
  assert.equal(home.trayId, 't1');
  const [token] = home.tokens.values();
  assert.deepEqual(
    { label: token.label, member: token.member, scopes: token.scopes, value: token.token },
    { label: 'seven cone', member: 'kernel:cone', scopes: SCOPES, value: given.token }
  );
  assert.deepEqual(first.home(), {
    homeId: home.homeId,
    ownerSecret: home.ownerSecret,
    trayId: 't1',
    users: { cone: { id: token.id, token: given.token } },
  });
  assert.deepEqual(opened(await first.ask({ op: 'ntfy' })), given);
  const reloaded = await seven(t, { kept, shared });
  assert.deepEqual(opened(await reloaded.ask({ op: 'ntfy' })), given);
  assert.equal(shared.gateway.claims.length, 1);
  assert.equal(home.tokens.size, 1);
});

test('each kernel user gets its own member and token, and two first requests at once claim one home', async (t) => {
  const made = await seven(t);
  const [cone, scoop, root] = await Promise.all([
    made.ask({ op: 'ntfy' }),
    made.ask({ op: 'ntfy' }, SCOOP),
    made.ask({ op: 'ntfy' }, ROOT),
  ]);
  assert.deepEqual(
    [cone, scoop, root].map((answer) => opened(answer).member),
    ['kernel:cone', 'kernel:scoop', 'kernel:root']
  );
  assert.equal(new Set([cone, scoop, root].map((answer) => opened(answer).token)).size, 3);
  assert.equal(made.gateway.claims.length, 1);
  assert.deepEqual(Object.keys(made.home().users).sort(), ['cone', 'root', 'scoop']);
});

test('a hook is made, listed and removed with the caller’s token; a taken name is EEXIST and a missing one ENOENT', async (t) => {
  const made = await seven(t);
  const hook = opened(
    await made.ask({ op: 'ntfy-hook', name: 'github', secret: 'hook-secret-value' })
  );
  const [stored] = made.gateway.homes.values().next().value.hooks.values();
  assert.deepEqual(hook, {
    name: 'github',
    topic: 'github',
    url: `${made.base}/hook/${stored.id}`,
    signed: true,
  });
  assert.equal(stored.member, 'kernel:cone');
  const topical = opened(await made.ask({ op: 'ntfy-hook', name: 'ci.main', topic: 'ci' }));
  assert.deepEqual([topical.topic, topical.signed], ['ci', false]);
  assert.deepEqual(await made.ask({ op: 'ntfy-hook', name: 'github' }), {
    reset: 'EEXIST: a hook named github already exists',
  });
  const listed = opened(await made.ask({ op: 'ntfy-hooks' }));
  assert.deepEqual(
    listed.hooks.map((each) => Object.keys(each).sort()),
    [
      ['created', 'name', 'signed', 'topic', 'url'],
      ['created', 'name', 'signed', 'topic', 'url'],
    ]
  );
  assert.deepEqual(
    listed.hooks.map(({ name, url }) => [name, url]),
    [
      ['github', hook.url],
      ['ci.main', topical.url],
    ]
  );
  assert.deepEqual(opened(await made.ask({ op: 'ntfy-unhook', name: 'github' })), {});
  assert.deepEqual(await made.ask({ op: 'ntfy-unhook', name: 'github' }), {
    reset: 'ENOENT: no hook is named github',
  });
  assert.deepEqual(
    opened(await made.ask({ op: 'ntfy-hooks' })).hooks.map(({ name }) => name),
    ['ci.main']
  );
});

test('rotating a token mints the new one first and revokes the old one by id, so the caller’s hooks survive', async (t) => {
  const made = await seven(t);
  const old = opened(await made.ask({ op: 'ntfy' }));
  const oldId = made.home().users.cone.id;
  opened(await made.ask({ op: 'ntfy-hook', name: 'github' }));
  const before = made.ntfy.requests.length;
  const fresh = opened(await made.ask({ op: 'ntfy', rotate: true }));
  assert.notEqual(fresh.token, old.token);
  assert.equal(fresh.member, 'kernel:cone');
  const { homeId } = made.home();
  assert.deepEqual(gatewayCalls({ requests: made.ntfy.requests.slice(before) }), [
    `POST /api/home/${homeId}/tokens`,
    `DELETE /api/home/${homeId}/tokens/${oldId}`,
  ]);
  assert.equal((await hooksOf(made.base, old.token)).status, 401);
  assert.equal(made.gateway.live(fresh.token), true);
  assert.deepEqual(
    opened(await made.ask({ op: 'ntfy-hooks' })).hooks.map(({ name }) => name),
    ['github']
  );
  assert.deepEqual(made.home().users.cone, {
    id: [...made.gateway.homes.get(homeId).tokens.keys()][0],
    token: fresh.token,
  });
});

test('a rotation whose revoke fails keeps the new token, says so, and revokes the old one on the next rotation', async (t) => {
  const made = await seven(t);
  const first = opened(await made.ask({ op: 'ntfy' }));
  made.gateway.fault('DELETE', /\/tokens\//, made.gateway.refuse(500, 'the home is busy'));
  assert.deepEqual(await made.ask({ op: 'ntfy', rotate: true }), {
    reset:
      'EIO: SLICC made a new ntfy token, but the gateway didn’t revoke the old one; rotate again to revoke it',
  });
  const second = made.home().users.cone;
  assert.equal(made.gateway.live(first.token), true);
  assert.equal(made.gateway.live(second.token), true);
  const third = opened(await made.ask({ op: 'ntfy', rotate: true }));
  assert.equal(made.gateway.live(first.token), false);
  assert.equal(made.gateway.live(second.token), false);
  assert.equal(made.gateway.live(third.token), true);
  assert.equal(made.home().users.cone.stale, undefined);
});

test('after slicc tray rotate, the next ntfy request rebinds the home with the new tray’s controller token and keeps its tokens', async (t) => {
  const made = await seven(t);
  const given = opened(await made.ask({ op: 'ntfy' }));
  const { homeId } = made.home();
  assert.deepEqual(opened(await made.ask({ op: 'rotate' }, ROOT)), {});
  assert.equal(made.made.tray.status().joinUrl.endsWith('/join/t2'), true);
  const before = made.ntfy.requests.length;
  assert.deepEqual(opened(await made.ask({ op: 'ntfy' })), given);
  const rebound = made.ntfy.requests.slice(before)[0];
  assert.deepEqual(
    [rebound.method, rebound.path, rebound.json],
    ['POST', `/api/home/${homeId}/rebind`, { controllerToken: 't2.controller-secret-2' }]
  );
  assert.equal(made.gateway.homes.get(homeId).trayId, 't2');
  assert.equal(made.home().trayId, 't2');
  assert.equal(made.gateway.claims.length, 1);
  const after = made.ntfy.requests.length;
  opened(await made.ask({ op: 'ntfy' }));
  assert.equal(
    made.ntfy.requests.slice(after).some(({ path }) => path.endsWith('/rebind')),
    false
  );
});

test('a home the gateway no longer has is claimed again, with fresh tokens, whether a hook request, a token request or a rebind finds out', async (t) => {
  const made = await seven(t);
  const old = opened(await made.ask({ op: 'ntfy' }));
  opened(await made.ask({ op: 'ntfy-hook', name: 'github' }));
  made.gateway.drop(made.home().homeId);
  assert.deepEqual(opened(await made.ask({ op: 'ntfy-hooks' })), { hooks: [] });
  assert.equal(made.gateway.claims.length, 2);
  const renewed = made.home();
  assert.equal(made.gateway.homes.has(renewed.homeId), true);
  assert.notEqual(renewed.users.cone.token, old.token);
  assert.deepEqual(Object.keys(renewed.users), ['cone']);
  made.gateway.drop(renewed.homeId);
  const again = opened(await made.ask({ op: 'ntfy' }));
  assert.equal(made.gateway.claims.length, 3);
  assert.equal(made.gateway.live(again.token), true);
  made.gateway.drop(made.home().homeId);
  opened(await made.ask({ op: 'rotate' }, ROOT));
  const rebound = opened(await made.ask({ op: 'ntfy' }));
  assert.equal(made.gateway.claims.at(-1), 't2.controller-secret-2');
  assert.equal(made.home().trayId, 't2');
  assert.equal(made.gateway.live(rebound.token), true);
});

test('a token the gateway refuses is replaced before the request goes on', async (t) => {
  const made = await seven(t);
  const old = opened(await made.ask({ op: 'ntfy' }));
  const home = made.gateway.homes.get(made.home().homeId);
  home.tokens.clear();
  const hook = opened(await made.ask({ op: 'ntfy-hook', name: 'deploy' }));
  assert.equal(hook.name, 'deploy');
  const now = opened(await made.ask({ op: 'ntfy' }));
  assert.notEqual(now.token, old.token);
  assert.equal(made.gateway.live(now.token), true);
  assert.equal(made.gateway.claims.length, 1);
});
