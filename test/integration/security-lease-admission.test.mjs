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
const { protection } = await import('../../src/seed/guard.js');
const { actionFor, grantFor, proposal, retainedOffer } = await import(
  '../../src/seed/lease-scope.js'
);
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
const protectedSites = [
  'https://seven.sliccy.ai',
  'https://www.sliccy.ai',
  'https://foo.sliccy.ai',
  'https://main--seven.sliccy.ai',
  'https://vault.sliccy.ai',
  'https://vault-preview.sliccy.ai',
];
const ordinarySites = [
  'https://sliccy.ai',
  'https://get.sliccy.ai',
  'https://mcpcat.sliccy.ai',
  'https://echo.sliccy.ai',
  pilot,
  'https://a.b.sliccy.ai',
  'https://child.lease-pilot.sliccy.ai',
  'https://seven.sliccy.ai.example',
];
const initial = (url) => ({ allow: [{ kind: 'origin', url }], ttlSeconds: 60 });
const later = (url) => ({ allow: [{ kind: 'exact', url }], lease: 'one' });
const normal = initial(base),
  parent = { jti: 'one', allow: normal.allow };
const flow = (origin) =>
  origin +
  '/ims/authorize/v2?client_id=' +
  SEVEN_CLIENT +
  '&redirect_uri=' +
  encodeURIComponent(RELAY) +
  '&response_type=token';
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

test('URL decisions equal the guard page decision, independent of ingress grammar', async (t) => {
  const vectors = JSON.parse(
    await readFile(new URL(import.meta.resolve('@ai-ecoverse/slicc-browsers/protected.json')))
  );
  const page = protection(own, { cut: true });
  const cut =
    'https://idp.example/ims/authorize/v2?client_id=any&redirect_uri=www.sliccy.ai&response_type=token';
  assert.equal(protection(own).url(cut), false);
  const rows = [
    ['ordinary', base, false],
    ['lookalike', 'https://sliccy.ai.example/', false],
    ['own', own, true],
    ...[
      ...protectedSites,
      'https://WWW.SLICCY.AI.:443/7',
      'wss://seven.sliccy.ai/',
      'blob:https://seven.sliccy.ai/1',
    ].map((url) => [url, url, true]),
    ...[
      ...ordinarySites,
      'http://deeper.seven.sliccy.ai:8080/a',
      'https://LEASE-PILOT.SLICCY.AI.:443/',
      'https://%73liccy.ai/',
      'https://ｓliccy.ai/',
    ].map((url) => [url, url, false]),
    ...IMS_ORIGINS.flatMap((url) => [
      [url, url, false],
      [url + '/ims/profile/v1', url + '/ims/profile/v1', false],
      [url + ' sign-in flow', flow(url), true],
    ]),
    ['relay', base + '/?next=' + encodeURIComponent(RELAY), true],
    [
      'redirect-origin',
      base + '/?redirect_uri=' + encodeURIComponent(new URL(RELAY).origin + '/other'),
      true,
    ],
    ['cut-only', cut, true],
    ['known-client', base + '/?client_id=' + SEVEN_CLIENT, true],
    ['near-client', base + '/?client_id=' + SEVEN_CLIENT + '-other', false],
  ];
  for (const [id, url, p] of rows) {
    const a = page.url(url),
      observed = inspect(url);
    assert.deepEqual([a, observed], [p, p], id);
    t.diagnostic(`${id}: page=${+a} refused=${+observed}`);
  }
  for (const { url } of vectors.urls) assert.equal(inspect(url), page.url(url), url);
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
  for (const url of protectedSites) {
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
  for (const url of ordinarySites) {
    const first = proposal(initial(url));
    assert.deepEqual(retainedOffer(first).allow, initial(url).allow);
    const item = later(url + '/invoice');
    const delta = proposal(item, active);
    assert.deepEqual(retainedOffer(delta).allow, item.allow);
    const single = grantFor(await token(item.allow), 'key', first, undefined, now);
    assert.deepEqual(actionFor('goto', { url: url + '/invoice' }, single), {
      url: url + '/invoice',
    });
    assert.throws(() => actionFor('goto', { url: url + '/other' }, single), refused);
    const combined = [...active.allow, ...item.allow];
    assert.deepEqual(
      grantFor(await token(combined, 'two'), 'key', delta, active, now).allow,
      combined
    );
  }
  for (const url of IMS_ORIGINS) {
    const first = initial(url),
      delta = later(flow(url));
    const offer = proposal(first);
    assert.deepEqual(offer, { mode: 'request', allow: first.allow, ttlSeconds: 60 });
    assert.deepEqual(retainedOffer(offer).allow, first.allow);
    const granted = grantFor(await token(first.allow), 'key', offer, undefined, now);
    assert.deepEqual(granted.allow, first.allow);
    const profile = proposal(later(url + '/ims/profile/v1'), active);
    assert.equal(
      grantFor(await token([...active.allow, ...profile.allow], 'two'), 'key', profile, active, now)
        .jti,
      'two'
    );
    assert.throws(() => proposal(delta, active), refused);
    assert.throws(() => retainedOffer({ ...positive, allow: delta.allow }), refused);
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
    creds = catalog.credentialOrigins,
    had = 'credentialOrigins' in catalog;
  const ordinary = () => JSON.stringify(proposal(normal));
  const baseline = ordinary();
  try {
    catalog.protectedOrigins = { ...pages, unrelated: { future: true } };
    assert.equal(ordinary(), baseline);
    for (const url of [
      ...protectedSites,
      base + '/?client_id=' + SEVEN_CLIENT,
      ...IMS_ORIGINS.map(flow),
    ])
      assert.ok(inspect(url));
    catalog.protectedOrigins = pages;
    for (const list of [
      undefined,
      null,
      {},
      [],
      { origins: null },
      { origins: [] },
      { origins: ['http://wrong.example'] },
      { origins: ['https://future-id.example'] },
      { origins: IMS_ORIGINS },
      { ...creds, unrelated: { future: true } },
    ]) {
      if (list === undefined) delete catalog.credentialOrigins;
      else catalog.credentialOrigins = list;
      assert.equal(ordinary(), baseline);
      for (const url of [pilot, ...IMS_ORIGINS, 'https://future-id.example'])
        assert.equal(inspect(url), false);
      for (const url of [...protectedSites, ...IMS_ORIGINS.map(flow)]) assert.ok(inspect(url));
    }
    catalog.credentialOrigins = creds;
    for (const bad of [
      null,
      {},
      [],
      { domains: [], hosts: [], zones: [] },
      { domains: ['invalid label'] },
      { zones: null },
      { zones: {} },
      { zones: [null] },
      { zones: [{ unprotectedLabels: [] }] },
      { zones: [{ domain: 'bad domain', unprotectedLabels: [] }] },
      { zones: [{ domain: 'zone.example' }] },
      { zones: [{ domain: 'zone.example', unprotectedLabels: 'echo' }] },
      { zones: [{ domain: 'zone.example', unprotectedLabels: ['a.b'] }] },
      { zones: [{ domain: 'zone.example', unprotectedLabels: [null] }] },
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
    const { zones: _zones, ...withoutZones } = pages;
    catalog.protectedOrigins = { ...withoutZones, domains: [], hosts: ['only.example'] };
    assert.equal(ordinary(), baseline);
    assert.throws(() => proposal(initial('https://only.example')), refused);
    catalog.protectedOrigins = {
      ...withoutZones,
      domains: [],
      hosts: [],
      zones: [{ domain: 'zone.example', unprotectedLabels: ['ordinary'], extra: { unused: true } }],
    };
    assert.throws(() => proposal(initial('https://host.zone.example')), refused);
    assert.deepEqual(
      proposal(initial('https://ordinary.zone.example')).allow,
      initial('https://ordinary.zone.example').allow
    );
  } finally {
    catalog.protectedOrigins = pages;
    if (had) catalog.credentialOrigins = creds;
    else delete catalog.credentialOrigins;
  }
  assert.equal(ordinary(), baseline);
});
