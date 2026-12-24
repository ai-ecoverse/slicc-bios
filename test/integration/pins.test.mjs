import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { test } from 'node:test';
import {
  builderOf,
  lockedGated,
  nestedCopies,
  npmFaults,
  read,
  SHIPPED_AT_ROOT,
  satisfies,
} from './pins-fixture.mjs';

const KERNEL = '@ai-ecoverse/slicc-kernel';

const AGENT = '@ai-ecoverse/slicc-agent';

const EXACT = /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/;

const SPECTRUM = '@ai-ecoverse/slicc-spectrum';

test('/opt/agent pins the same slicc-kernel as the base set, and pnpm resolves only that one', async () => {
  const base = JSON.parse(await read('package.json')).dependencies[KERNEL];
  const agent = JSON.parse(await read('agent/package.json')).dependencies[KERNEL];
  assert.ok(base);
  assert.equal(agent, base);
  const resolved = [
    ...(await read('agent/pnpm-lock.yaml')).matchAll(
      /^ {2}'@ai-ecoverse\/slicc-kernel@([^']+)':$/gm
    ),
  ].map(([, version]) => version);
  assert.deepEqual([...new Set(resolved)], [base]);
});

test('the installer loads requestRelease from the slicc-kernel version the base set pins', async () => {
  const base = JSON.parse(await read('package.json')).dependencies[KERNEL];
  const source = await readFile(new URL('../../src/installer.js', import.meta.url), 'utf8');
  const loaded = [...source.matchAll(/npm\/@ai-ecoverse\/slicc-kernel@([^/]+)\//g)];
  assert.deepEqual(
    loaded.map(([, version]) => version),
    [base]
  );
});

test('a package whose shipped code the unit tests load from the root is pinned at the root as in the base set', async () => {
  const root = JSON.parse(await readFile(new URL('../../package.json', import.meta.url), 'utf8'));
  const base = JSON.parse(await read('package.json')).dependencies;
  for (const name of SHIPPED_AT_ROOT) {
    assert.ok(base[name], `${name} is in the base set`);
    assert.equal(
      root.devDependencies[name],
      base[name],
      `${name}: root ${root.devDependencies[name]}, base set ${base[name]}`
    );
  }
  const agent = JSON.parse(await read('agent/package.json')).dependencies;
  assert.equal(root.devDependencies[AGENT], agent[AGENT], `${AGENT}: root and /opt/agent`);
});

test('the pinned slicc-kernel satisfies every pinned package’s engines and peers', async () => {
  const kernel = JSON.parse(await read('package.json')).dependencies[KERNEL];
  const wanted = [];
  for (const file of ['package-lock.json']) {
    for (const [path, entry] of Object.entries(JSON.parse(await read(file)).packages)) {
      if (!path) continue;
      const name = `${file} ${path.split('node_modules/').at(-1)}@${entry.version}`;
      const range = entry.engines?.['slicc-kernel'];
      if (range) wanted.push([name, range]);
      const peer = entry.peerDependencies?.[KERNEL];
      if (peer) wanted.push([`${name} (peer)`, peer]);
    }
  }
  for (const file of ['pnpm-lock.yaml', 'agent/pnpm-lock.yaml', 'tailscale/pnpm-lock.yaml']) {
    const text = await read(file);
    for (const [, name, range] of text.matchAll(
      /^ {2}'?([^\s':]+)'?:\n(?: {4}.*\n)*? {4}engines: \{[^}]*slicc-kernel: '([^']+)'/gm
    )) {
      wanted.push([`${file} ${name}`, range]);
    }
    for (const [, name, range] of text.matchAll(
      /^ {2}'?([^\s':]+)'?:\n(?: {4}.*\n)*? {4}peerDependencies:\n(?: {6}.*\n)*? {6}'@ai-ecoverse\/slicc-kernel': '([^']+)'/gm
    )) {
      wanted.push([`${file} ${name} (peer)`, range]);
    }
  }
  assert.ok(wanted.length >= 5, `found ${wanted.length} kernel requirements`);
  assert.ok(
    wanted.some(([what]) => /slicc-agent@.*\(peer\)$/.test(what)),
    'the agent’s kernel peer is checked'
  );
  const unmet = wanted.filter(([, range]) => !satisfies(kernel, range));
  assert.deepEqual(unmet, [], `slicc-kernel ${kernel} doesn't satisfy these`);
});

test('every base-set package that names another base-set package as a peer or dependency resolves to its one top-level pin, never a nested second copy', async () => {
  const lock = JSON.parse(await read('package-lock.json'));
  assert.deepEqual(nestedCopies(lock), []);
  const nested = Object.keys(lock.packages).filter((path) =>
    /node_modules\/@ai-ecoverse\/[^/]+\/node_modules\/@ai-ecoverse\//.test(path)
  );
  assert.deepEqual(nested, []);
});

test('the nested-copy check catches a package that pins an older copy of a base-set package, as wasm-xz 5.8.4-7 pinned coreutils', () => {
  const lock = (xz) => ({
    packages: {
      '': {},
      'node_modules/@ai-ecoverse/wasm-coreutils': { version: '9.12.0-15' },
      'node_modules/@ai-ecoverse/wasm-xz': { version: '5.8.4-7', ...xz },
      'node_modules/@ai-ecoverse/wasm-xz/node_modules/@ai-ecoverse/wasm-coreutils': {
        version: '9.12.0-13',
      },
    },
  });
  assert.deepEqual(
    nestedCopies(lock({ dependencies: { '@ai-ecoverse/wasm-coreutils': '9.12.0-13' } })),
    ['@ai-ecoverse/wasm-xz@5.8.4-7 nests @ai-ecoverse/wasm-coreutils@9.12.0-13 beside 9.12.0-15']
  );
  const flat = {
    packages: {
      '': {},
      'node_modules/@ai-ecoverse/wasm-coreutils': { version: '9.12.0-15' },
      'node_modules/@ai-ecoverse/wasm-xz': {
        version: '5.8.4-8',
        peerDependencies: {
          '@ai-ecoverse/wasm-coreutils': '*',
          '@ai-ecoverse/wasm-sed': '>=4.10.0-6',
        },
      },
    },
  };
  assert.deepEqual(nestedCopies(flat), []);
  flat.packages['node_modules/@ai-ecoverse/wasm-xz'].peerDependencies[
    '@ai-ecoverse/wasm-coreutils'
  ] = '>=9.12.0-16';
  assert.deepEqual(nestedCopies(flat), [
    '@ai-ecoverse/wasm-xz@5.8.4-8 wants @ai-ecoverse/wasm-coreutils >=9.12.0-16, the base set has 9.12.0-15',
  ]);
});

test('/opt/agent’s npm lock has its manifest’s dependencies at its root, and each exact pin there is the version of its top-level entry', async () => {
  const manifest = JSON.parse(await read('agent/package.json')).dependencies;
  const lock = JSON.parse(await read('agent/package-lock.json')).packages;
  const root = lock['']?.dependencies ?? {};
  const names = [...new Set([...Object.keys(manifest), ...Object.keys(root)])].sort();
  assert.deepEqual(
    names
      .filter((name) => root[name] !== manifest[name])
      .map(
        (name) =>
          `agent/package-lock.json root ${name} ${root[name] ?? 'missing'}, agent/package.json ${manifest[name] ?? 'missing'}`
      ),
    []
  );
  const exact = Object.entries(manifest).filter(([, version]) => EXACT.test(version));
  assert.deepEqual(
    [AGENT, KERNEL].filter((name) => !exact.some(([pinned]) => pinned === name)),
    [],
    'agent/package.json pins these to an exact version'
  );
  assert.deepEqual(
    exact
      .filter(([name, version]) => lock[`node_modules/${name}`]?.version !== version)
      .map(
        ([name, version]) =>
          `agent/package-lock.json node_modules/${name} ${lock[`node_modules/${name}`]?.version ?? 'missing'}, agent/package.json ${version}`
      ),
    []
  );
});

test('the agent’s slicc-spectrum peer range accepts the base set’s slicc-spectrum, so page and agent agree on one spectrum', async () => {
  const spectrum = JSON.parse(await read('package.json')).dependencies[SPECTRUM];
  const agent = JSON.parse(await read('agent/package-lock.json')).packages[
    'node_modules/@ai-ecoverse/slicc-agent'
  ];
  const range = agent.peerDependencies?.[SPECTRUM];
  assert.ok(range, `slicc-agent ${agent.version} names a slicc-spectrum peer`);
  assert.ok(
    satisfies(spectrum, range),
    `slicc-agent ${agent.version} wants slicc-spectrum ${range}, the base set has ${spectrum}`
  );
});

test('the range check reads the forms the packages use', () => {
  assert.equal(satisfies('1.47.1', '>=1.44.0'), true);
  assert.equal(satisfies('1.100.0', '^1.98.0'), true);
  assert.equal(satisfies('1.96.1', '^1.98.0'), false);
  assert.equal(satisfies('2.0.0', '^1.98.0'), false);
  assert.equal(satisfies('0.3.1', '^0.3.0'), true);
  assert.equal(satisfies('0.4.0', '^0.3.0'), false);
  assert.equal(satisfies('1.43.1', '>=1.44.0'), false);
  assert.equal(satisfies('1.47.1', '>=1.26.3 <2'), true);
  assert.equal(satisfies('2.0.0', '>=1.26.3 <2'), false);
  assert.equal(satisfies('1.47.1', '1.47.1'), true);
  assert.equal(satisfies('1.48.0-rc.1', '>=1.48.0'), false);
  assert.equal(satisfies('1.48.0', '>=1.48.0-rc.1'), true);
  assert.equal(satisfies('1.48.0-rc.2', '>=1.48.0-rc.1'), true);
  assert.equal(satisfies('1.48.0-rc.1', '1.48.0-rc.1'), true);
  assert.throws(() => satisfies('1.0.0', '~1.0.0'), /unsupported range clause/);
  assert.equal(satisfies('1.112.1', '^1.112.0 || ^2.0.0'), true);
  assert.equal(satisfies('2.0.0', '^1.112.0 || ^2.0.0'), true);
  assert.equal(satisfies('1.111.0', '^1.112.0 || ^2.0.0'), false);
  assert.equal(satisfies('3.0.0', '^1.112.0 || ^2.0.0'), false);
  assert.throws(() => satisfies('1.0.0', '^1.0.0 || ~1.0.0'), /unsupported range clause/);
  assert.throws(() => satisfies('1.0.0', '^1.0.0 ||'), /unsupported range clause/);
});

const PIN = {
  name: '@ai-ecoverse/slicc-kernel',
  version: '1.2.3',
  integrity: `sha512-${Buffer.from('tarball').toString('base64')}`,
};
const RELEASE = '/@ai-ecoverse%2fslicc-kernel/1.2.3';
const ATTESTED = '/-/npm/v1/attestations/@ai-ecoverse%2fslicc-kernel@1.2.3';
const LIMITS = { limit: 3000, each: 200, pause: 10 };

const attested = (repository) => {
  const statement = {
    predicate: {
      buildDefinition: {
        externalParameters: {
          workflow: { repository, path: 'ci.yml', ref: 'refs/heads/main' },
        },
      },
    },
    subject: [{ digest: { sha512: Buffer.from('tarball').toString('hex') } }],
  };
  const payload = Buffer.from(JSON.stringify(statement)).toString('base64');
  return {
    attestations: [
      {
        predicateType: 'https://slsa.dev/provenance/v1',
        bundle: { dsseEnvelope: { payload } },
      },
    ],
  };
};
const BUILT = attested('https://github.com/ai-ecoverse/slicc-kernel');

async function fakeNpm(t, answers) {
  const asked = { [RELEASE]: 0, [ATTESTED]: 0 };
  const server = createServer((request, response) => {
    const list = answers[request.url];
    const answer = list[Math.min(asked[request.url]++, list.length - 1)];
    if (answer === 'silent') return;
    const [status, body] = typeof answer === 'number' ? [answer, {}] : [200, answer];
    response.writeHead(status).end(JSON.stringify(body));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => {
    server.close();
    server.closeAllConnections();
  });
  return { asked, registry: `http://127.0.0.1:${server.address().port}` };
}

test('npm is asked again after a 5xx, a 429, no answer or an attestation it does not have yet, and the pin then passes', async (t) => {
  const { asked, registry } = await fakeNpm(t, {
    [ATTESTED]: [404, 503, BUILT],
    [RELEASE]: [502, 429, 'silent', {}],
  });
  assert.deepEqual(await npmFaults(PIN, { ...LIMITS, registry }), []);
  assert.deepEqual(asked, { [ATTESTED]: 3, [RELEASE]: 4 });
});

test('a pin another repository built, a deprecated pin and a version npm does not have fail on the first answer', async (t) => {
  const wrong = await fakeNpm(t, {
    [ATTESTED]: [attested('https://github.com/someone/slicc-kernel'), BUILT],
    [RELEASE]: [{ deprecated: 'broken' }, {}],
  });
  assert.deepEqual(await npmFaults(PIN, { ...LIMITS, registry: wrong.registry }), [
    'built by https://github.com/someone/slicc-kernel ci.yml at refs/heads/main, not ai-ecoverse/slicc-kernel at main',
    'deprecated on npm: broken',
  ]);
  assert.deepEqual(wrong.asked, { [ATTESTED]: 1, [RELEASE]: 1 });
  const absent = await fakeNpm(t, { [ATTESTED]: [BUILT], [RELEASE]: [404, {}] });
  await assert.rejects(npmFaults(PIN, { ...LIMITS, registry: absent.registry }), /answered 404/);
  assert.equal(absent.asked[RELEASE], 1);
});

test('npm that stays down, or never has the attestation, fails once the limit is over and says what it answered', async (t) => {
  const limits = { ...LIMITS, limit: 300 };
  const down = await fakeNpm(t, { [ATTESTED]: [BUILT], [RELEASE]: [502] });
  await assert.rejects(
    npmFaults(PIN, { ...limits, registry: down.registry }),
    /slicc-kernel\/1\.2\.3 answered 502, asked \d+ times in 300 ms/
  );
  const bare = await fakeNpm(t, { [ATTESTED]: [404], [RELEASE]: [{}] });
  assert.deepEqual(await npmFaults(PIN, { ...limits, registry: bare.registry }), [
    'no npm provenance',
  ]);
});

test('every gated pin is a release its own repository built from main, with npm provenance for that tarball, not deprecated on npm, and homescoop withdrew none', async (t) => {
  const { exceptionsOf, ruled } = await import('../../src/seed/packages.js');
  const exceptions = exceptionsOf(JSON.parse(await read('optional/exceptions.json')));
  assert.ok(exceptions, "bios's copy of homescoop's certification exceptions is schema 1");
  const found = await lockedGated();
  const pins = new Set(found.keys());
  const wrong = [];
  await Promise.all(
    [...found].map(async ([key, [file, integrity]]) => {
      const at = key.lastIndexOf('@');
      const [name, version] = [key.slice(0, at), key.slice(at + 1)];
      for (const fault of await npmFaults({ name, version, integrity }))
        wrong.push(`${file} ${key}: ${fault}`);
      const withdrawn = builderOf(name) === 'homescoop' && ruled(exceptions, name, version, pins);
      if (withdrawn) wrong.push(`${file} ${key}: ${withdrawn}`);
    })
  );
  assert.deepEqual(wrong.sort(), []);
  t.diagnostic(`provenance: PASS ${found.size} gated pins`);
});
