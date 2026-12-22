import assert from 'node:assert/strict';
import { test } from 'node:test';
import { TRAY_OPS_TEXT } from '../../src/seed/facade.js';
import {
  HIDDEN,
  HOOK_NAME,
  HOOK_SECRET,
  HOOK_TOPIC,
  NO_USER,
  NTFY_KEY,
  NTFY_UNSAVED,
  ROTATE,
  UNREADY,
} from '../../src/seed/ntfy.js';
import { SESSION_KEY } from '../../src/seed/tray.js';
import { UNIDENTIFIED } from '../../src/seed/users.js';
import { storage } from './full-storage-security-fixture.mjs';
import { CONE, gatewayCalls, opened, ROOT, SCOOP, seven } from './ntfy-gateway-fixture.mjs';

const OPS = [
  { op: 'ntfy' },
  { op: 'ntfy', rotate: true },
  { op: 'ntfy-hooks' },
  { op: 'ntfy-hook', name: 'github' },
  { op: 'ntfy-unhook', name: 'github' },
];

test('every ntfy request answers ENOTCONN while the tray isn’t led, and reaches no gateway', async (t) => {
  const made = await seven(t, { lead: false });
  for (const open of OPS)
    assert.deepEqual(await made.ask(open), { reset: `ENOTCONN: ${UNREADY}` }, open.op);
  assert.deepEqual(gatewayCalls(made.ntfy), []);
});

test('bad arguments answer EINVAL, and a caller without a kernel user name EACCES, before anything reaches the gateway', async (t) => {
  const made = await seven(t);
  const cases = [
    [{ op: 'ntfy', rotate: 'yes' }, ROTATE],
    [{ op: 'ntfy-hook' }, HOOK_NAME],
    [{ op: 'ntfy-hook', name: 'GitHub' }, HOOK_NAME],
    [{ op: 'ntfy-hook', name: 'x'.repeat(65) }, HOOK_NAME],
    [{ op: 'ntfy-unhook', name: 7 }, HOOK_NAME],
    [{ op: 'ntfy-hook', name: 'ci.main' }, HOOK_TOPIC],
    [{ op: 'ntfy-hook', name: 'api' }, HOOK_TOPIC],
    [{ op: 'ntfy-hook', name: 'github', topic: 'file' }, HOOK_TOPIC],
    [{ op: 'ntfy-hook', name: 'github', topic: 'a/b' }, HOOK_TOPIC],
    [{ op: 'ntfy-hook', name: 'github', secret: 'short' }, HOOK_SECRET],
    [{ op: 'ntfy-hook', name: 'github', secret: 's'.repeat(257) }, HOOK_SECRET],
    [{ op: 'ntfy-hook', name: 'github', secret: 12345678 }, HOOK_SECRET],
    [{ op: 'ntfy-everything' }, TRAY_OPS_TEXT],
  ];
  for (const [open, text] of cases)
    assert.deepEqual(await made.ask(open), { reset: `EINVAL: ${text}` }, JSON.stringify(open));
  const nameless = { ...CONE, user: undefined };
  assert.deepEqual(await made.ask({ op: 'ntfy' }, nameless), { reset: `EACCES: ${UNIDENTIFIED}` });
  for (const caller of [
    { ...CONE, user: 'a b' },
    { ...CONE, uid: undefined },
    { ...CONE, uid: -1 },
    { ...CONE, uid: '1000' },
  ])
    assert.deepEqual(await made.ask({ op: 'ntfy' }, caller), { reset: `EACCES: ${NO_USER}` });
  assert.deepEqual(gatewayCalls(made.ntfy), []);
});

test('a gateway 429 answers EAGAIN and says its retry-after; other refusals answer EIO with the gateway’s error, and a 400 EINVAL', async (t) => {
  const made = await seven(t);
  const { fault, refuse } = made.gateway;
  fault('POST', /^\/api\/home$/, refuse(429, 'too many claims; try again later'));
  assert.deepEqual(await made.ask({ op: 'ntfy' }), {
    reset: 'EAGAIN: the ntfy gateway is rate-limiting: too many claims; try again later',
  });
  opened(await made.ask({ op: 'ntfy' }));
  fault('GET', /^\/api\/hooks$/, refuse(429, 'too many messages', { 'retry-after': '60' }));
  assert.deepEqual(await made.ask({ op: 'ntfy-hooks' }), {
    reset: 'EAGAIN: the ntfy gateway is rate-limiting: too many messages; try again after 60 s',
  });
  const date = 'Wed, 21 Oct 2026 07:28:00 GMT';
  fault('POST', /^\/api\/hooks$/, refuse(429, 'slow down', { 'retry-after': date }));
  assert.deepEqual(await made.ask({ op: 'ntfy-hook', name: 'github' }), {
    reset: `EAGAIN: the ntfy gateway is rate-limiting: slow down; try again after ${date}`,
  });
  fault('POST', /^\/api\/hooks$/, refuse(400, 'a hook needs a name and a topic'));
  assert.deepEqual(await made.ask({ op: 'ntfy-hook', name: 'github' }), {
    reset: 'EINVAL: the ntfy gateway answered 400: a hook needs a name and a topic',
  });
  fault('DELETE', /^\/api\/hooks\//, { status: 502, headers: { 'content-type': 'text/html' } });
  assert.deepEqual(await made.ask({ op: 'ntfy-unhook', name: 'github' }), {
    reset: 'EIO: the ntfy gateway answered 502: HTTP 502',
  });
  fault('GET', /^\/api\/hooks$/, refuse(403, 'forbidden'));
  assert.deepEqual(await made.ask({ op: 'ntfy' }), {
    reset: 'EIO: the ntfy gateway answered 403: forbidden',
  });
  const { homeId } = made.home();
  made.kept.setItem(NTFY_KEY, JSON.stringify({ ...made.home(), trayId: 'elsewhere' }));
  fault('POST', /\/rebind$/, refuse(403, 'the tray hub did not confirm this controller token'));
  assert.deepEqual(await made.ask({ op: 'ntfy-hooks' }), {
    reset: 'EIO: the ntfy gateway answered 403: the tray hub did not confirm this controller token',
  });
  assert.equal(made.home().homeId, homeId);
});

test('a claim the tray hub doesn’t confirm, and a gateway nobody answers, are EIO', async (t) => {
  const made = await seven(t);
  made.hub.issued.clear();
  assert.deepEqual(await made.ask({ op: 'ntfy' }), {
    reset: 'EIO: the ntfy gateway answered 403: the tray hub did not confirm this controller token',
  });
  assert.equal(made.kept.getItem(NTFY_KEY), null);
  await made.ntfy.close();
  const answer = await made.ask({ op: 'ntfy' });
  assert.match(answer.reset, /^EIO: SLICC couldn’t reach the ntfy gateway: /);
});

test('the owner secret, the tokens, the controller token and hook secrets never reach slicc tray status, the tray’s status, a log or an error', async (t) => {
  const logged = [];
  for (const method of ['log', 'info', 'warn', 'error', 'debug'])
    t.mock.method(console, method, (...args) => logged.push(args.map(String).join(' ')));
  const made = await seven(t);
  opened(await made.ask({ op: 'ntfy' }));
  opened(await made.ask({ op: 'ntfy' }, SCOOP));
  const secret = 'whsec-hook-secret-value';
  opened(await made.ask({ op: 'ntfy-hook', name: 'github', secret }));
  const { ownerSecret, users } = made.home();
  const [cone, scoop] = [users.cone, users.scoop];
  const controller = JSON.parse(made.kept.getItem(SESSION_KEY)).controllerUrl.split('/').at(-1);
  const hidden = [ownerSecret, cone.token, scoop.token, controller, secret];
  made.gateway.fault('POST', /^\/api\/hooks$/, ({ bearer, json }) =>
    made.gateway.refuse(500, `refused ${bearer} with ${json.secret}`)
  );
  made.gateway.fault('POST', /\/tokens$/, ({ bearer }) =>
    made.gateway.refuse(500, `the owner ${bearer} may not mint`)
  );
  const failed = [
    await made.ask({ op: 'ntfy-hook', name: 'other', secret }),
    await made.ask({ op: 'ntfy', rotate: true }),
  ];
  assert.deepEqual(failed, [
    { reset: `EIO: the ntfy gateway answered 500: refused ${HIDDEN} with ${HIDDEN}` },
    { reset: `EIO: the ntfy gateway answered 500: the owner ${HIDDEN} may not mint` },
  ]);
  const shown = JSON.stringify([
    await made.ask({ op: 'status' }, ROOT),
    await made.ask({ op: 'status' }),
    made.made.tray.status(),
    made.network.status(),
    failed,
    logged,
  ]);
  for (const value of hidden) assert.equal(shown.includes(value), false, value);
  assert.match(shown, /"tray":"ready"/);
});

test('when this browser’s storage refuses the record, a claimed home is deleted and a minted token revoked, and the request says why', async (t) => {
  const kept = storage({}, { set: [NTFY_KEY] });
  const made = await seven(t, { kept });
  assert.deepEqual(await made.ask({ op: 'ntfy' }), { reset: `EIO: ${NTFY_UNSAVED}` });
  const [home] = made.gateway.homes.values();
  assert.equal(home.deleted, true);
  assert.equal(kept.getItem(NTFY_KEY), null);
  kept.set.length = 0;
  opened(await made.ask({ op: 'ntfy' }));
  const cone = made.home().users.cone;
  kept.set.push(NTFY_KEY);
  assert.deepEqual(await made.ask({ op: 'ntfy' }, SCOOP), { reset: `EIO: ${NTFY_UNSAVED}` });
  assert.deepEqual(await made.ask({ op: 'ntfy', rotate: true }), {
    reset: `EIO: ${NTFY_UNSAVED}`,
  });
  const live = made.gateway.homes.get(made.home().homeId);
  assert.deepEqual(
    [...live.tokens.values()].map(({ member, token }) => [member, token]),
    [['kernel:cone', cone.token]]
  );
  assert.deepEqual(Object.keys(made.home().users), ['cone']);
  assert.equal(made.vault.records.get('NTFY_TOKEN_U1000').value, cone.token);
  assert.equal(made.vault.records.get('NTFY_TOKEN_U1000').placeholder, cone.placeholder);
});

test('a record this browser’s storage can’t give back whole is left behind, and a new home is claimed', async (t) => {
  const made = await seven(t, { kept: storage({ [NTFY_KEY]: '{"homeId":' }) });
  const given = opened(await made.ask({ op: 'ntfy' }));
  assert.equal(made.gateway.claims.length, 1);
  assert.equal(made.home().users.cone.placeholder, given.placeholder);
  made.kept.setItem(NTFY_KEY, JSON.stringify({ homeId: made.home().homeId }));
  opened(await made.ask({ op: 'ntfy' }));
  assert.equal(made.gateway.claims.length, 2);
});
