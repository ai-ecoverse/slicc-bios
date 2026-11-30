import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { registerHooks } from 'node:module';
import test from 'node:test';
import catalog from '@ai-ecoverse/slicc-browsers/catalog.json' with { type: 'json' };

Object.defineProperty(globalThis, 'localStorage', {
  configurable: true,
  value: { getItem: () => null, setItem() {} },
});
const own = 'https://seven.example.test';
Object.defineProperty(globalThis, 'location', { configurable: true, value: { origin: own } });
const { IMS_ORIGINS, RELAY, SEVEN_CLIENT, rememberClient } = await import(
  '../../src/seed/adobe.js'
);
const { credentials, protection } = await import('../../src/seed/guard.js');
const { grantFor, proposal, retainedOffer } = await import('../../src/seed/lease-scope.js');
const scope = new URL('../../src/seed/lease-scope.js', import.meta.url);
const view = scope.href + '?direct-url';
const observer = registerHooks({
  load(url, ctx, next) {
    const loaded = next(url, ctx);
    if (url !== view) return loaded;
    return {
      ...loaded,
      source: Buffer.from(loaded.source).toString() + '\nexport { checkRules };',
    };
  },
});
const { checkRules } = await import(view).finally(() => observer.deregister());
const base = 'https://billing.example',
  pilot = 'https://lease-pilot.sliccy.ai';
const initial = (url) => ({ allow: [{ kind: 'origin', url }], ttlSeconds: 60 });
const later = (url) => ({ allow: [{ kind: 'exact', url }], lease: 'one' });
const normal = initial(base),
  parent = { jti: 'one', allow: normal.allow };
const refused = { reason: 'E_SCOPE' },
  unavailable = { reason: 'E_UNAVAILABLE' };
const inspect = (url) => {
  try {
    checkRules([{ url }]);
    return false;
  } catch (e) {
    assert.equal(e.reason, 'E_SCOPE');
    return true;
  }
};

const keys = await crypto.subtle.generateKey('Ed25519', false, ['sign', 'verify']);
const encode = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
const now = 1800000000000;
async function token(allow, jti = 'one') {
  const head = { typ: 'slicc-cdp-lease+jwt', alg: 'Ed25519' },
    body = {
      iss: 'fixture',
      aud: 'fixture',
      browser_session: 'fixture',
      cnf: { jkt: 'key' },
      exp: now / 1000 + 60,
      jti,
      allow,
    };
  const input = encode(head) + '.' + encode(body),
    bytes = Buffer.from(input);
  const signature = await crypto.subtle.sign('Ed25519', keys.privateKey, bytes);
  assert.ok(await crypto.subtle.verify('Ed25519', keys.publicKey, signature, bytes));
  return input + '.' + Buffer.from(signature).toString('base64url');
}

test('URL decisions equal the guard page/credential union, independent of ingress grammar', async (t) => {
  const vectors = JSON.parse(
    await readFile(new URL(import.meta.resolve('@ai-ecoverse/slicc-browsers/protected.json')))
  );
  const page = protection(own, { cut: true }),
    cred = credentials(catalog.credentialOrigins.origins);
  const cut =
    'https://idp.example/ims/authorize/v2?client_id=any&redirect_uri=www.sliccy.ai&response_type=token';
  assert.equal(protection(own).url(cut), false);
  const rows = [
    ['ordinary', base, false, false],
    ['lookalike', 'https://sliccy.ai.example/', false, false],
    ['own', own, true, false],
    ...[
      'https://sliccy.ai',
      'https://www.sliccy.ai',
      pilot,
      'https://seven.sliccy.ai',
      'https://vault.sliccy.ai',
      'http://deeper.seven.sliccy.ai:8080/a',
      'https://LEASE-PILOT.SLICCY.AI.:443/',
      'wss://seven.sliccy.ai/',
      'blob:https://seven.sliccy.ai/1',
      'https://%73liccy.ai/',
      'https://ｓliccy.ai/',
    ].map((url) => [url, url, true, false]),
    ...[...new Set([...IMS_ORIGINS, ...catalog.credentialOrigins.origins])].map((url) => [
      url,
      url,
      false,
      true,
    ]),
    ['relay', base + '/?next=' + encodeURIComponent(RELAY), true, false],
    [
      'redirect-origin',
      base + '/?redirect_uri=' + encodeURIComponent(new URL(RELAY).origin + '/other'),
      true,
      false,
    ],
    ['cut-only', cut, true, false],
    ['known-client', base + '/?client_id=' + SEVEN_CLIENT, true, false],
    ['near-client', base + '/?client_id=' + SEVEN_CLIENT + '-other', false, false],
  ];
  for (const [id, url, p, c] of rows) {
    const a = page.url(url),
      b = cred.url(url),
      observed = inspect(url);
    assert.deepEqual([a, b, observed], [p, c, p || c], id);
    t.diagnostic(`${id}: page=${+a} credential=${+b} union=${+(a || b)} refused=${+observed}`);
  }
  for (const { url } of vectors.urls) {
    const a = page.url(url),
      b = cred.url(url);
    assert.equal(inspect(url), a || b, url);
  }
  t.diagnostic(`catalog URL rows: ${vectors.urls.length}`);
  const added = 'fixture-remembered-client',
    url = base + '/?client_id=' + added;
  assert.equal(inspect(url), false);
  rememberClient(added);
  assert.equal(inspect(url), true);
});

test('protected rules are refused at initial, later, retained and every signed grant rule', async () => {
  const positive = proposal(normal);
  assert.deepEqual(positive, { mode: 'request', allow: normal.allow, ttlSeconds: 60 });
  const retained = retainedOffer(positive);
  assert.equal(JSON.stringify(retained), JSON.stringify(positive));
  assert.notEqual(retained.allow[0], positive.allow[0]);
  assert.ok([retained, retained.allow, retained.allow[0]].every(Object.isFrozen));
  const active = grantFor(await token(normal.allow), 'key', positive, undefined, now);
  const next = later('https://receipts.example/r');
  const ordinary = proposal(next, active);
  assert.equal(
    grantFor(await token([...active.allow, ...ordinary.allow], 'two'), 'key', ordinary, active, now)
      .jti,
    'two'
  );
  for (const url of [pilot, 'https://seven.sliccy.ai', 'https://vault.sliccy.ai', ...IMS_ORIGINS]) {
    const first = initial(url),
      delta = later(url + '/invoice');
    assert.throws(() => proposal(first), refused);
    assert.throws(() => proposal(delta, active), refused);
    assert.throws(() => proposal(next, { ...active, allow: first.allow }), refused);
    assert.throws(() => retainedOffer({ ...positive, allow: first.allow }), refused);
    const signed = await token(first.allow);
    assert.throws(() => grantFor(signed, 'key', first, undefined, now), refused);
    const cumulative = await token([...active.allow, ...delta.allow], 'two');
    assert.throws(
      () => grantFor(cumulative, 'key', { ...ordinary, allow: delta.allow }, active, now),
      refused
    );
  }
  assert.throws(() => proposal({ ...normal, allow: later(pilot + '/').allow }), {
    reason: 'E_UNSUPPORTED',
  });
});

test('only consumed policy fields control admission; malformed inputs cannot admit an ordinary rule', () => {
  const pages = catalog.protectedOrigins,
    creds = catalog.credentialOrigins;
  const ordinary = () => JSON.stringify(proposal(normal));
  const baseline = ordinary();
  try {
    catalog.protectedOrigins = { ...pages, unrelated: { future: true } };
    catalog.credentialOrigins = { ...creds, unrelated: { future: true } };
    assert.equal(ordinary(), baseline);
    for (const url of [pilot, ...IMS_ORIGINS, base + '/?client_id=' + SEVEN_CLIENT])
      assert.ok(inspect(url));
    catalog.credentialOrigins = { origins: ['https://future-id.example'] };
    assert.ok(inspect('https://future-id.example'));
    for (const url of IMS_ORIGINS) assert.ok(inspect(url));
    for (const bad of [
      null,
      {},
      [],
      { domains: [] },
      { domains: ['invalid label'] },
      { hosts: null },
      { schemes: ['https'] },
      { schemes: ['http'] },
      { schemes: 'https' },
      { innerSchemes: [null] },
      { anySchemes: 3 },
      { protectedSchemes: ['B'] },
      { schemeExceptions: ['chrome://newtab/'] },
      { aboutScheme: '' },
      { inheriting: ['about:blank/'] },
      { unparseable: 'open' },
      { keptOrigins: ['https://kept.example:443'] },
    ]) {
      catalog.protectedOrigins =
        bad && !Array.isArray(bad) && Object.keys(bad).length ? { ...pages, ...bad } : bad;
      assert.throws(ordinary, unavailable);
    }
    catalog.protectedOrigins = pages;
    for (const bad of [
      null,
      {},
      [],
      { origins: null },
      { origins: [] },
      { origins: ['http://wrong.example'] },
      { origins: ['https://a.example:443'] },
      { origins: ['https://a.example/'] },
      { origins: ['https://user@a.example'] },
    ]) {
      catalog.credentialOrigins = bad;
      assert.throws(ordinary, unavailable);
    }
  } finally {
    catalog.protectedOrigins = pages;
    catalog.credentialOrigins = creds;
  }
  assert.equal(ordinary(), baseline);
});
