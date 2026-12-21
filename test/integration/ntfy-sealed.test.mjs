import assert from 'node:assert/strict';
import { test } from 'node:test';
import { NTFY, NTFY_KEY, NTFY_UNSAVED, SEAL_LATER } from '../../src/seed/ntfy.js';
import { storage } from './full-storage-security-fixture.mjs';
import {
  CONE,
  gatewayCalls,
  gatewayOf,
  opened,
  ROOT,
  SCOOP,
  sealer,
  seven,
} from './ntfy-gateway-fixture.mjs';

const LATER = { reset: `EAGAIN: ${SEAL_LATER}` };

const minted = (ntfy, since = 0) =>
  gatewayCalls({ requests: ntfy.requests.slice(since) }).filter((call) =>
    /^POST \/api\/home\/[^/]+\/tokens$/.test(call)
  );

test('a token handed out before sealing is rotated by the first ntfy request: the new one is sealed and the old one revoked by id, while hooks survive', async (t) => {
  const kept = storage();
  const shared = await gatewayOf(t);
  const earlier = await seven(t, { kept, shared });
  opened(await earlier.ask({ op: 'ntfy-hook', name: 'github' }));
  const { id, token } = earlier.home().users.cone;
  kept.setItem(NTFY_KEY, JSON.stringify({ ...earlier.home(), users: { cone: { id, token } } }));
  const vault = sealer();
  const made = await seven(t, { kept, shared, vault });
  assert.deepEqual(
    opened(await made.ask({ op: 'ntfy-hooks' })).hooks.map(({ name }) => name),
    ['github']
  );
  assert.equal(made.gateway.live(token), true);
  const since = made.ntfy.requests.length;
  const given = opened(await made.ask({ op: 'ntfy' }));
  const { homeId, users } = made.home();
  assert.deepEqual(gatewayCalls({ requests: made.ntfy.requests.slice(since) }), [
    `POST /api/home/${homeId}/tokens`,
    `DELETE /api/home/${homeId}/tokens/${id}`,
  ]);
  assert.equal(made.gateway.live(token), false);
  assert.equal(made.gateway.live(users.cone.token), true);
  const record = vault.records.get('NTFY_TOKEN_U1000');
  assert.deepEqual(given, {
    host: NTFY,
    member: 'kernel:cone',
    secret: 'NTFY_TOKEN_U1000',
    placeholder: record.placeholder,
  });
  assert.deepEqual([record.value, record.uids], [users.cone.token, [1000]]);
  assert.deepEqual(
    opened(await made.ask({ op: 'ntfy-hooks' })).hooks.map(({ name }) => name),
    ['github']
  );
  const again = made.ntfy.requests.length;
  assert.deepEqual(opened(await made.ask({ op: 'ntfy' })), given);
  assert.deepEqual(minted(made.ntfy, again), []);
});

test('a kernel user whose uid changed gets a token sealed under its new uid, and the one sealed for the old uid is revoked', async (t) => {
  const made = await seven(t);
  opened(await made.ask({ op: 'ntfy' }));
  const old = made.home().users.cone;
  const moved = opened(await made.ask({ op: 'ntfy' }, { ...CONE, uid: 1005 }));
  assert.equal(moved.secret, 'NTFY_TOKEN_U1005');
  const now = made.home().users.cone;
  assert.deepEqual(made.vault.records.get('NTFY_TOKEN_U1005').uids, [1005]);
  assert.equal(made.vault.records.get('NTFY_TOKEN_U1005').value, now.token);
  assert.equal(made.gateway.live(old.token), false);
  assert.equal(now.secret, 'NTFY_TOKEN_U1005');
});

test('while the vault is locked or missing nothing is minted: setup, a rotation and a hook request that needs a first token answer EAGAIN, and a sealed token still serves hooks and setup', async (t) => {
  const vault = sealer({ locked: true });
  const made = await seven(t, { vault });
  for (const open of [
    { op: 'ntfy' },
    { op: 'ntfy', rotate: true },
    { op: 'ntfy-hooks' },
    { op: 'ntfy-hook', name: 'github' },
    { op: 'ntfy-unhook', name: 'github' },
  ])
    assert.deepEqual(await made.ask(open), LATER, JSON.stringify(open));
  assert.deepEqual(minted(made.ntfy), []);
  assert.deepEqual(vault.seals, []);
  vault.state.locked = false;
  const given = opened(await made.ask({ op: 'ntfy' }));
  opened(await made.ask({ op: 'ntfy-hook', name: 'github' }));
  const sealed = made.home().users.cone;
  vault.state.locked = true;
  const since = made.ntfy.requests.length;
  assert.deepEqual(await made.ask({ op: 'ntfy', rotate: true }), LATER);
  assert.deepEqual(await made.ask({ op: 'ntfy' }, SCOOP), LATER);
  assert.deepEqual(opened(await made.ask({ op: 'ntfy' })), given);
  assert.deepEqual(
    opened(await made.ask({ op: 'ntfy-hooks' })).hooks.map(({ name }) => name),
    ['github']
  );
  assert.deepEqual(minted(made.ntfy, since), []);
  assert.deepEqual(made.home().users, { cone: sealed });
  assert.equal(made.gateway.live(sealed.token), true);
  const bare = await seven(t, { vault: null });
  assert.deepEqual(await bare.ask({ op: 'ntfy' }), LATER);
  assert.deepEqual(minted(bare.ntfy), []);
});

test('a seal the vault refuses revokes the token just minted and answers EAGAIN; a refused rotation leaves the old token live and sealed', async (t) => {
  const vault = sealer();
  const made = await seven(t, { vault });
  vault.state.refuse = Object.assign(new Error('vault is locked: unlock it in the vault window'), {
    code: 'EACCES',
  });
  assert.deepEqual(await made.ask({ op: 'ntfy' }), LATER);
  const { homeId } = made.home();
  const home = made.gateway.homes.get(homeId);
  const [first] = vault.seals;
  assert.deepEqual(gatewayCalls(made.ntfy).slice(-2), [
    `POST /api/home/${homeId}/tokens`,
    `DELETE /api/home/${homeId}/tokens/${made.ntfy.requests.at(-1).path.split('/').at(-1)}`,
  ]);
  assert.equal(made.gateway.live(first.value), false);
  assert.equal(home.tokens.size, 0);
  assert.deepEqual(made.home().users, {});
  vault.state.refuse = null;
  const given = opened(await made.ask({ op: 'ntfy' }));
  const old = made.home().users.cone;
  vault.state.refuse = Object.assign(new Error('the vault is busy'), { code: 'EIO' });
  assert.deepEqual(await made.ask({ op: 'ntfy', rotate: true }), LATER);
  assert.deepEqual(made.home().users.cone, old);
  assert.deepEqual(
    [...home.tokens.values()].map(({ token }) => token),
    [old.token]
  );
  assert.equal(vault.records.get(given.secret).value, old.token);
});

test('a rotation this browser’s storage refuses seals the earlier token again, even when the revoke can’t reach the gateway', async (t) => {
  const kept = storage();
  const net = await gatewayOf(t);
  let down = false;
  const fetch = (url, init) =>
    down && init?.method === 'DELETE'
      ? Promise.reject(new TypeError('the network is down'))
      : net.fetch(url, init);
  const made = await seven(t, { kept, shared: { ...net, fetch } });
  const given = opened(await made.ask({ op: 'ntfy' }));
  const old = made.home().users.cone;
  kept.set.push(NTFY_KEY);
  down = true;
  assert.deepEqual(await made.ask({ op: 'ntfy', rotate: true }), {
    reset: `EIO: ${NTFY_UNSAVED}`,
  });
  const record = made.vault.records.get(given.secret);
  assert.deepEqual([record.value, record.placeholder], [old.token, given.placeholder]);
  assert.equal(made.vault.seals.length, 3);
  assert.deepEqual(made.home().users.cone, old);
});

test('no facade answer, error, tray status or log carries a gateway token, whichever request fails and however', async (t) => {
  const logged = [];
  for (const method of ['log', 'info', 'warn', 'error', 'debug'])
    t.mock.method(console, method, (...args) => logged.push(args.map(String).join(' ')));
  const vault = sealer();
  const made = await seven(t, { vault });
  const answers = [];
  const ask = async (open, stamp) => answers.push(await made.ask(open, stamp));
  for (const stamp of [CONE, SCOOP, ROOT]) {
    await ask({ op: 'ntfy' }, stamp);
    await ask({ op: 'ntfy', rotate: true }, stamp);
  }
  await ask({ op: 'ntfy-hook', name: 'github', secret: 'whsec-0123456789' });
  await ask({ op: 'ntfy-hooks' });
  await ask({ op: 'ntfy-unhook', name: 'github' });
  const { fault, refuse } = made.gateway;
  fault('GET', /^\/api\/hooks$/, ({ bearer }) => refuse(500, `the token ${bearer} is busy`));
  await ask({ op: 'ntfy' });
  fault('POST', /^\/api\/hooks$/, ({ bearer }) => refuse(400, `bad hook for ${bearer}`));
  await ask({ op: 'ntfy-hook', name: 'deploy' });
  fault('DELETE', /\/tokens\//, ({ bearer }) => refuse(500, `${bearer} can't revoke`));
  await ask({ op: 'ntfy', rotate: true });
  vault.state.refuse = Object.assign(new Error(`refused ${made.home().users.cone.token}`), {
    code: 'EIO',
  });
  await ask({ op: 'ntfy', rotate: true });
  vault.state.refuse = null;
  vault.state.locked = true;
  await ask({ op: 'ntfy', rotate: true });
  await ask({ op: 'status' }, ROOT);
  assert.equal(answers.filter((answer) => answer.opened?.placeholder).length, 6);
  assert.equal(answers.filter((answer) => answer.reset).length, 5);
  const shown = JSON.stringify([answers, made.made.tray.status(), made.network.status(), logged]);
  assert.doesNotMatch(shown, /tk_/);
});
