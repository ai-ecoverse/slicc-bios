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
  sealer,
  seven,
} from './ntfy-gateway-fixture.mjs';

test('the first ntfy request claims a gateway home with the led tray’s controller token, mints the caller’s token and seals it in the vault; later ones reuse both, after a reload too', async (t) => {
  const kept = storage();
  const shared = await gatewayOf(t);
  const vault = sealer();
  const first = await seven(t, { kept, shared, vault });
  const given = opened(await first.ask({ op: 'ntfy' }));
  assert.deepEqual(Object.keys(given), ['host', 'member', 'secret', 'placeholder']);
  assert.equal(given.host, NTFY);
  assert.equal(given.member, 'kernel:cone');
  assert.equal(given.secret, 'NTFY_TOKEN_U1000');
  assert.match(given.placeholder, /^fnox_proxy_[0-9a-f]{24}$/);
  assert.deepEqual(shared.gateway.claims, ['t1.controller-secret-1']);
  const [home] = shared.gateway.homes.values();
  assert.equal(home.trayId, 't1');
  const [token] = home.tokens.values();
  assert.deepEqual(
    { label: token.label, member: token.member, scopes: token.scopes },
    { label: 'seven cone', member: 'kernel:cone', scopes: SCOPES }
  );
  assert.deepEqual(vault.seals, [
    {
      kind: 'secret',
      name: 'NTFY_TOKEN_U1000',
      value: token.token,
      source: 'settings',
      uids: [1000],
    },
  ]);
  assert.deepEqual(first.home(), {
    homeId: home.homeId,
    ownerSecret: home.ownerSecret,
    trayId: 't1',
    users: {
      cone: {
        id: token.id,
        token: token.token,
        secret: 'NTFY_TOKEN_U1000',
        placeholder: given.placeholder,
      },
    },
  });
  assert.deepEqual(opened(await first.ask({ op: 'ntfy' })), given);
  const reloaded = await seven(t, { kept, shared, vault });
  assert.deepEqual(opened(await reloaded.ask({ op: 'ntfy' })), given);
  assert.equal(shared.gateway.claims.length, 1);
  assert.equal(home.tokens.size, 1);
  assert.equal(vault.seals.length, 1);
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
  assert.deepEqual(
    [cone, scoop, root].map((answer) => opened(answer).secret),
    ['NTFY_TOKEN_U1000', 'NTFY_TOKEN_U1001', 'NTFY_TOKEN_U0']
  );
  assert.equal(new Set([cone, scoop, root].map((answer) => opened(answer).placeholder)).size, 3);
  const users = made.home().users;
  assert.equal(new Set([users.cone.token, users.scoop.token, users.root.token]).size, 3);
  assert.deepEqual(made.vault.seals.map(({ name, uids, value }) => [name, uids, value]).sort(), [
    ['NTFY_TOKEN_U0', [0], users.root.token],
    ['NTFY_TOKEN_U1000', [1000], users.cone.token],
    ['NTFY_TOKEN_U1001', [1001], users.scoop.token],
  ]);
  assert.equal(made.gateway.claims.length, 1);
  assert.deepEqual(Object.keys(users).sort(), ['cone', 'root', 'scoop']);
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

test('rotating a token mints the new one first, seals it under the same placeholder and revokes the old one by id, so the caller’s hooks survive', async (t) => {
  const made = await seven(t);
  const old = opened(await made.ask({ op: 'ntfy' }));
  const { id: oldId, token: oldToken } = made.home().users.cone;
  opened(await made.ask({ op: 'ntfy-hook', name: 'github' }));
  const before = made.ntfy.requests.length;
  const fresh = opened(await made.ask({ op: 'ntfy', rotate: true }));
  assert.deepEqual(fresh, old);
  const { homeId } = made.home();
  assert.deepEqual(gatewayCalls({ requests: made.ntfy.requests.slice(before) }), [
    `POST /api/home/${homeId}/tokens`,
    `DELETE /api/home/${homeId}/tokens/${oldId}`,
  ]);
  const now = made.home().users.cone;
  assert.notEqual(now.token, oldToken);
  assert.equal((await hooksOf(made.base, oldToken)).status, 401);
  assert.equal(made.gateway.live(now.token), true);
  assert.equal(made.vault.records.get('NTFY_TOKEN_U1000').value, now.token);
  assert.deepEqual(
    opened(await made.ask({ op: 'ntfy-hooks' })).hooks.map(({ name }) => name),
    ['github']
  );
  assert.deepEqual(now, {
    id: [...made.gateway.homes.get(homeId).tokens.keys()][0],
    token: now.token,
    secret: 'NTFY_TOKEN_U1000',
    placeholder: old.placeholder,
  });
});

test('a rotation whose revoke fails keeps the new token, says so, and revokes the old one on the next rotation', async (t) => {
  const made = await seven(t);
  opened(await made.ask({ op: 'ntfy' }));
  const first = made.home().users.cone;
  made.gateway.fault('DELETE', /\/tokens\//, made.gateway.refuse(500, 'the home is busy'));
  assert.deepEqual(await made.ask({ op: 'ntfy', rotate: true }), {
    reset:
      'EIO: SLICC made a new ntfy token, but the gateway didn’t revoke the old one; rotate again to revoke it',
  });
  const second = made.home().users.cone;
  assert.equal(made.gateway.live(first.token), true);
  assert.equal(made.gateway.live(second.token), true);
  opened(await made.ask({ op: 'ntfy', rotate: true }));
  const third = made.home().users.cone;
  assert.equal(made.gateway.live(first.token), false);
  assert.equal(made.gateway.live(second.token), false);
  assert.equal(made.gateway.live(third.token), true);
  assert.equal(made.vault.records.get('NTFY_TOKEN_U1000').value, third.token);
  assert.equal(third.stale, undefined);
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
  const given = opened(await made.ask({ op: 'ntfy' }));
  const old = made.home().users.cone;
  const sealed = () => made.vault.records.get('NTFY_TOKEN_U1000').value;
  opened(await made.ask({ op: 'ntfy-hook', name: 'github' }));
  made.gateway.drop(made.home().homeId);
  assert.deepEqual(opened(await made.ask({ op: 'ntfy-hooks' })), { hooks: [] });
  assert.equal(made.gateway.claims.length, 2);
  const renewed = made.home();
  assert.equal(made.gateway.homes.has(renewed.homeId), true);
  assert.notEqual(renewed.users.cone.token, old.token);
  assert.equal(sealed(), renewed.users.cone.token);
  assert.deepEqual(Object.keys(renewed.users), ['cone']);
  made.gateway.drop(renewed.homeId);
  assert.deepEqual(opened(await made.ask({ op: 'ntfy' })), given);
  assert.equal(made.gateway.claims.length, 3);
  assert.equal(made.gateway.live(sealed()), true);
  made.gateway.drop(made.home().homeId);
  opened(await made.ask({ op: 'rotate' }, ROOT));
  assert.deepEqual(opened(await made.ask({ op: 'ntfy' })), given);
  assert.equal(made.gateway.claims.at(-1), 't2.controller-secret-2');
  assert.equal(made.home().trayId, 't2');
  assert.equal(made.gateway.live(sealed()), true);
});

test('a token the gateway refuses is replaced before the request goes on', async (t) => {
  const made = await seven(t);
  const given = opened(await made.ask({ op: 'ntfy' }));
  const old = made.home().users.cone;
  const home = made.gateway.homes.get(made.home().homeId);
  home.tokens.clear();
  const hook = opened(await made.ask({ op: 'ntfy-hook', name: 'deploy' }));
  assert.equal(hook.name, 'deploy');
  assert.deepEqual(opened(await made.ask({ op: 'ntfy' })), given);
  const now = made.home().users.cone;
  assert.notEqual(now.token, old.token);
  assert.equal(made.gateway.live(now.token), true);
  assert.equal(made.vault.records.get('NTFY_TOKEN_U1000').value, now.token);
  assert.equal(made.gateway.claims.length, 1);
});
