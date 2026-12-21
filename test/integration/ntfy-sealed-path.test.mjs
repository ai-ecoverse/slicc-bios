import assert from 'node:assert/strict';
import { test } from 'node:test';
import { VAULT_CAUSES } from '../../src/seed/causes.js';
import { SEAL_LATER } from '../../src/seed/ntfy.js';
import { eventually } from './bios.mjs';
import { bounded } from './full-storage-security-fixture.mjs';
import { opened, ROOT, SCOOP } from './ntfy-gateway-fixture.mjs';
import { RULE, sealedPath, WELCOMED } from './ntfy-sealed-fixture.mjs';

const LATER = { reset: `EAGAIN: ${SEAL_LATER}` };

const keepalives = (events, at) =>
  events.filter((event) => event.at === at && event.line?.event === 'keepalive').length;

test('a kernel program streams and publishes on ntfy.sliccy.ai with only the placeholder; the vault fills the sealed token, and a rotation keeps the placeholder while the cut stream reconnects with the new token', async (t) => {
  const path = await sealedPath(t);
  const given = await path.setup();
  const [sealed] = path.sealing.seals;
  assert.deepEqual(
    [sealed.op, sealed.kind, sealed.name, sealed.source, sealed.uids, sealed.value],
    ['seal', 'secret', 'NTFY_TOKEN_U1000', 'settings', [1000], path.home().users.cone.token]
  );
  const refused = await path.pub('cone', given.placeholder, 'alerts', 'no rule yet');
  assert.equal(refused.code, 'EACCES');
  assert.match(refused.failed, /no-rule/);
  path.sealing.rules.push({ secret: given.secret, ...RULE });
  const listening = path.sub('cone', given.placeholder, 'alerts', 2, 3);
  await eventually(() => assert.ok(keepalives(listening.events, 0) >= 3, listening.events));
  const published = await path.pub('cone', given.placeholder, 'alerts', 'deploy finished');
  assert.equal(published.status, 200, JSON.stringify(published));
  await eventually(() =>
    assert.ok(
      listening.events.some((event) => event.line?.message === 'deploy finished'),
      listening.events
    )
  );
  const before = path.home().users.cone.token;
  const rotated = opened(await path.ask({ op: 'ntfy', rotate: true }));
  assert.deepEqual(rotated, given);
  const after = path.home().users.cone.token;
  assert.notEqual(after, before);
  assert.equal(path.gateway.live(before), false);
  assert.equal(path.sealing.records.get(given.secret).value, after);
  assert.equal(
    await bounded(listening.run, 'the subscriber to read its second stream', 10_000).then(
      (done) => done.status
    ),
    0
  );
  assert.ok(listening.events.some((event) => event.at === 0 && event.ended));
  assert.deepEqual(
    listening.events.filter((event) => 'status' in event).map(({ at, status }) => [at, status]),
    [
      [0, 200],
      [1, 200],
    ]
  );
  const streams = path.ntfy.requests.filter(
    ({ method, path: at }) => method === 'GET' && at === '/alerts/json'
  );
  assert.deepEqual(
    streams.map(({ authorization }) => authorization),
    [`Bearer ${before}`, `Bearer ${after}`]
  );
  const posts = path.ntfy.requests.filter(({ path: at }) => at === '/alerts');
  assert.deepEqual(
    posts.map(({ authorization }) => authorization),
    [`Bearer ${before}`]
  );
  assert.equal(JSON.stringify([listening.events, published, refused]).includes('tk_'), false);
  assert.deepEqual(path.plain, []);
});

test('a placeholder sealed for one kernel user is refused with record-uid for every other uid, root included', async (t) => {
  const path = await sealedPath(t);
  const cone = await path.setup();
  path.sealing.rules.push({ secret: cone.secret, ...RULE });
  assert.equal((await path.pub('cone', cone.placeholder, 'alerts', 'mine')).status, 200);
  for (const user of ['scoop', 'root']) {
    const answer = await path.pub(user, cone.placeholder, 'alerts', 'not mine');
    assert.equal(answer.code, 'EACCES', user);
    assert.ok(
      answer.failed.includes(
        `the credentialed request was refused (record-uid): ${VAULT_CAUSES['record-uid']}`
      ),
      answer.failed
    );
  }
  assert.deepEqual(
    path.sealing.forwards.map(({ owner }) => owner.uid),
    [1000, 1001, 0]
  );
  const scoop = await path.setup(SCOOP);
  const root = await path.setup(ROOT);
  assert.deepEqual([scoop.secret, root.secret], ['NTFY_TOKEN_U1001', 'NTFY_TOKEN_U0']);
  assert.equal(path.ntfy.requests.filter(({ path: at }) => at === '/alerts').length, 1);
});

test('while the vault is locked the placeholder is refused with vault-locked and a rotation answers EAGAIN; a seal the vault refuses answers EAGAIN too, and after both the same placeholder works', async (t) => {
  const path = await sealedPath(t);
  const given = await path.setup();
  path.sealing.rules.push({ secret: given.secret, ...RULE });
  const token = path.home().users.cone.token;
  await path.sealing.status({ ...WELCOMED, locked: true });
  const refused = await path.pub('cone', given.placeholder, 'alerts', 'locked');
  assert.equal(refused.code, 'EACCES');
  assert.ok(refused.failed.includes('(vault-locked)'), refused.failed);
  assert.deepEqual(await path.ask({ op: 'ntfy', rotate: true }), LATER);
  await path.sealing.status(WELCOMED);
  path.sealing.state.refuse = {
    code: 'EACCES',
    message: 'vault is locked: unlock it in the vault window',
  };
  assert.deepEqual(await path.ask({ op: 'ntfy', rotate: true }), LATER);
  assert.equal(path.home().users.cone.token, token);
  assert.equal(path.sealing.records.get(given.secret).value, token);
  assert.equal(path.gateway.live(token), true);
  path.sealing.state.refuse = null;
  assert.deepEqual(opened(await path.ask({ op: 'ntfy', rotate: true })), given);
  assert.equal(path.gateway.live(token), false);
  const published = await path.pub('cone', given.placeholder, 'alerts', 'unlocked');
  assert.equal(published.status, 200, JSON.stringify(published));
  assert.equal(
    path.ntfy.requests.find(({ path: at }) => at === '/alerts').authorization,
    `Bearer ${path.home().users.cone.token}`
  );
});
