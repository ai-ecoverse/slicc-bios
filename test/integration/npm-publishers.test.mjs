import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { describe, refusal, withNpm } from '../../src/seed/packages.js';
import {
  CDP,
  CDP_RELEASE,
  CLI,
  fakeNpm,
  GIT,
  gate,
  integrityOf,
  key,
  lockOf,
  OPTIONAL,
  PUBLISHERS,
} from './npm-fixture.mjs';

const OUTSIDE = "it didn't come from SLICC's own build";

function releasesOf(name, change = {}) {
  const { versions, built } = PUBLISHERS[name];
  const deps = name.endsWith('sliccy-browser') ? { dependencies: { [CDP.name]: CDP.version } } : {};
  return versions.map((version, i) => ({
    name,
    version,
    built,
    ...deps,
    ...(i === versions.length - 1 ? change : {}),
  }));
}

async function shipped(releases, { kernel, ...options } = {}) {
  const { fetcher, asked } = fakeNpm(releases, options);
  const real = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    const at = new URL(url);
    if (at.protocol !== 'file:') return real(url, init);
    return readFile(at).then(
      (body) => new Response(body),
      () => new Response('not found', { status: 404 })
    );
  };
  try {
    const { loadCatalog } = await import('../../src/seed/packages.js');
    const catalog = await loadCatalog(OPTIONAL, { fetcher, kernel });
    const byName = new Map(catalog.entries.map((entry) => [entry.package, entry]));
    return { ...catalog, byName, asked };
  } finally {
    globalThis.fetch = real;
  }
}

test('a release that needs a newer kernel than the running one is withheld for the newest one that fits, even when the deployed base set has that kernel', async () => {
  const lock = await readFile(new URL('../package-lock.json', OPTIONAL), 'utf8');
  const { version } = JSON.parse(lock).packages['node_modules/@ai-ecoverse/slicc-kernel'];
  const engines = { 'slicc-kernel': `>=${version}` };
  const releases = [GIT, { ...GIT, version: '2.56.0-19', engines }];
  const offered = async (kernel) => {
    const { npm, byName } = await shipped(releases, { kernel });
    return (await npm.offer(byName.get(GIT.name), new Map())).version;
  };
  assert.equal(await offered(version), '2.56.0-19');
  assert.equal(await offered('1.129.0'), '2.56.0-18');
});

test('with no optional pins, the catalog names the publishers of slicc-jsh, mcpcat, wasi-slicc and sliccy-browser, and seven offers each at npm’s latest when its provenance passes', async () => {
  const names = Object.keys(PUBLISHERS);
  const releases = [CDP, ...names.flatMap((name) => releasesOf(name))];
  const { npm, byName, asked } = await shipped(releases);
  for (const file of ['package.json', 'package-lock.json'])
    assert.ok(!asked.some(({ url }) => url.endsWith(`/optional/${file}`)), file);
  const entries = names.map((name) => byName.get(name));
  for (const entry of entries) assert.equal(entry.pin, undefined, entry.package);
  const found = await npm.lookAll(entries, new Map());
  for (const name of names) {
    const latest = PUBLISHERS[name].versions.at(-1);
    const info = found.get(name);
    assert.deepEqual(
      [info.version, info.withheld, info.newer],
      [latest, undefined, undefined],
      name
    );
    const it = `${name}@${latest}`;
    const lock = name.endsWith('sliccy-browser') ? lockOf(it, key(CDP)) : lockOf(it);
    assert.equal(await npm.gate(lock, it), null, name);
  }
});

test('a publisher on shared-web’s pipeline releases from ci.yml: a ci.yml build at refs/heads/main is offered, from a branch or under another name it isn’t', async () => {
  const PIPELINE = '.github/workflows/ci.yml';
  for (const [name, { versions, built }] of Object.entries(PUBLISHERS)) {
    const [good, latest] = versions;
    const fresh = await shipped([
      CDP,
      ...releasesOf(name, { built: { ...built, path: PIPELINE } }),
    ]);
    const info = (await fresh.npm.lookAll([fresh.byName.get(name)], new Map())).get(name);
    assert.deepEqual([info.version, info.newer], [latest, undefined], name);
    for (const change of [{ ref: 'refs/heads/next' }, { path: '.github/workflows/ci.yaml' }]) {
      const bad = await shipped([
        CDP,
        ...releasesOf(name, { built: { ...built, path: PIPELINE, ...change } }),
      ]);
      const row = (await bad.npm.lookAll([bad.byName.get(name)], new Map())).get(name);
      assert.deepEqual(
        [row.version, row.newer?.reason],
        [good, "it didn't come from SLICC's own build"],
        `${name} ${JSON.stringify(change)}`
      );
    }
  }
  const browser = '@ai-ecoverse/sliccy-browser';
  const piped = await shipped([
    { ...CDP, built: { ...CDP_RELEASE, path: PIPELINE } },
    ...releasesOf(browser),
  ]);
  const row = (await piped.npm.lookAll([piped.byName.get(browser)], new Map())).get(browser);
  assert.deepEqual([row.version, row.withheld], ['0.1.41', undefined], 'a slicc-cdp from ci.yml');
});

test('a new publisher’s release built by another repo, another workflow or a maintenance branch isn’t offered: the row lists it and offers the newest release that passes', async () => {
  const cases = [
    [{ repository: 'someone/fork' }, () => OUTSIDE],
    [{ path: '.github/workflows/manual.yml' }, () => OUTSIDE],
    [{ ref: 'refs/heads/release-0.x' }, () => OUTSIDE],
    [{ provenance: false }, () => 'npm has no record of where it was built'],
  ];
  for (const [name, { versions, built }] of Object.entries(PUBLISHERS)) {
    for (const [change, why] of cases) {
      const bad = 'provenance' in change ? change : { built: { ...built, ...change } };
      const { npm, byName } = await shipped([CDP, ...releasesOf(name, bad)]);
      const [good, latest] = versions;
      const reason = why(`${name.slice(13)} ${latest}`, built.repository);
      const info = (await npm.lookAll([byName.get(name)], new Map())).get(name);
      assert.deepEqual(
        [info.version, info.newer],
        [good, { version: latest, reason }],
        `${name} ${JSON.stringify(change)}`
      );
      const it = `${name}@${latest}`;
      const lock = name.endsWith('sliccy-browser') ? lockOf(it, key(CDP)) : lockOf(it);
      assert.deepEqual(await npm.gate(lock, it), { why: reason }, name);
    }
  }
});

test('wasi-slicc, slicc-jsh and mcpcat built by their own ci.yml on main, the shared pipeline, are offered like their release.yml builds, while one built by another workflow isn’t', async () => {
  for (const name of ['@ai-ecoverse/wasi-slicc', '@ai-ecoverse/slicc-jsh', '@ai-ecoverse/mcpcat']) {
    const { versions, built } = PUBLISHERS[name];
    const [good, latest] = versions;
    const pipeline = await shipped(
      releasesOf(name, { built: { ...built, path: '.github/workflows/ci.yml' } })
    );
    const info = (await pipeline.npm.lookAll([pipeline.byName.get(name)], new Map())).get(name);
    assert.deepEqual([info.version, info.newer], [latest, undefined], name);
    assert.equal(
      await pipeline.npm.gate(lockOf(`${name}@${latest}`), `${name}@${latest}`),
      null,
      name
    );
    const other = await shipped(
      releasesOf(name, { built: { ...built, path: '.github/workflows/publish.yml' } })
    );
    const found = (await other.npm.lookAll([other.byName.get(name)], new Map())).get(name);
    const reason = "it didn't come from SLICC's own build";
    assert.deepEqual([found.version, found.newer], [good, { version: latest, reason }], name);
  }
});

test('a release npm marks deprecated is never offered, from latest, the walk-back or an exact match in certs.json: wasi-slicc 1.44.4 and everything before 1.44.1, and a deprecated mcpcat latest', async () => {
  const name = '@ai-ecoverse/wasi-slicc';
  const why = 'superseded; use >=1.47.3';
  const releases = [
    { name, version: '1.41.0', built: CLI, deprecated: why, notLatest: true },
    ...['1.44.0', '1.44.3', '1.44.4'].map((version) => ({
      name,
      version,
      built: CLI,
      ...(version === '1.44.3' ? {} : { deprecated: why }),
    })),
  ];
  const { npm, byName, certified: exact } = await shipped(releases);
  const info = (await npm.lookAll([byName.get(name)], new Map())).get(name);
  assert.deepEqual(
    [info.version, info.newer],
    ['1.44.3', { version: '1.44.4', reason: `wasi-slicc 1.44.4 is deprecated on npm: ${why}` }]
  );
  assert.deepEqual(await npm.gate(lockOf(`${name}@1.44.0`), `${name}@1.44.0`), {
    why: `wasi-slicc 1.44.0 is deprecated on npm: ${why}`,
  });
  const old = `${name}@1.41.0`;
  assert.ok(exact.has(old), 'certs.json has 1.41.0');
  assert.deepEqual(await npm.gate(new Map([[old, exact.get(old)]]), old), {
    why: `wasi-slicc 1.41.0 is deprecated on npm: ${why}`,
  });
  const row = describe(withNpm(byName.get(name), info), '1.41.0', null);
  assert.deepEqual(
    [row.state, row.version, row.offered, row.actions],
    ['outdated', '1.41.0', '1.44.3', ['update', 'remove']],
    'a profile on the deprecated 1.41.0 is offered the newest release that passes as its update'
  );
  const theirs = describe(withNpm(byName.get(name), info), null, null, [
    { version: '1.41.0', where: '/home/.local/share/pnpm', user: 'cone', manager: 'pnpm' },
  ]);
  assert.deepEqual(
    [theirs.state, theirs.offered, theirs.actions],
    ['outdated', '1.44.3', ['update']]
  );
  const mcpcat = '@ai-ecoverse/mcpcat';
  const dropped = await shipped(releasesOf(mcpcat, { deprecated: 'broken stdio' }));
  const listed = (await dropped.npm.lookAll([dropped.byName.get(mcpcat)], new Map())).get(mcpcat);
  assert.deepEqual(
    [listed.version, listed.newer],
    ['0.18.0', { version: '0.18.1', reason: 'mcpcat 0.18.1 is deprecated on npm: broken stdio' }]
  );
});

test('sliccy-browser is offered only with a slicc-cdp from slicc-cdp’s release workflow that npm doesn’t deprecate, whatever its certified tag says, and only from slicc-cdp’s sliccy-browser workflow; the new publishers meet homescoop’s exceptions and the kernel’s engines too', async () => {
  const browser = '@ai-ecoverse/sliccy-browser';
  const tagged = { tags: { [CDP.name]: { certified: CDP.version } } };
  const untagged = await shipped([CDP, ...releasesOf(browser)]);
  const fine = (await untagged.npm.lookAll([untagged.byName.get(browser)], new Map())).get(browser);
  assert.deepEqual([fine.version, fine.withheld], ['0.1.41', undefined]);
  const bare = { ...CDP, built: undefined, provenance: false };
  const off = await shipped([bare, ...releasesOf(browser)], tagged);
  const info = (await off.npm.lookAll([off.byName.get(browser)], new Map())).get(browser);
  assert.equal(info.withheld, 'npm has no record of where its slicc-cdp 1.30.30 was built');
  const elsewhere = [
    { ref: `refs/tags/v${CDP.version}` },
    { path: '.github/workflows/manual.yml' },
    { repository: 'someone/slicc-cdp' },
  ];
  for (const change of elsewhere) {
    const moved = await shipped(
      [{ ...CDP, built: { ...CDP_RELEASE, ...change } }, ...releasesOf(browser)],
      tagged
    );
    const row = (await moved.npm.lookAll([moved.byName.get(browser)], new Map())).get(browser);
    assert.equal(
      row.withheld,
      "its slicc-cdp 1.30.30 didn't come from SLICC's own build",
      JSON.stringify(change)
    );
  }
  const old = await shipped([{ ...CDP, deprecated: 'use 1.31' }, ...releasesOf(browser)], tagged);
  const held = (await old.npm.lookAll([old.byName.get(browser)], new Map())).get(browser);
  assert.equal(held.withheld, 'slicc-cdp 1.30.30 is deprecated on npm: use 1.31');
  const cdpRelease = { repository: 'ai-ecoverse/slicc-cdp', path: '.github/workflows/release.yml' };
  const wrong = await shipped([CDP, ...releasesOf(browser, { built: cdpRelease })]);
  const it = `${browser}@0.1.41`;
  assert.deepEqual(await wrong.npm.gate(lockOf(it, key(CDP)), it), {
    why: "it didn't come from SLICC's own build",
  });
  const mcpcat = '@ai-ecoverse/mcpcat';
  const live = {
    schema: 1,
    entries: [
      {
        package: mcpcat,
        versions: ['0.18.1'],
        verdict: 'fail',
        issue: 'https://github.com/ai-ecoverse/mcpcat/issues/1',
      },
    ],
  };
  const ruled = await shipped(releasesOf(mcpcat), { live });
  const withdrawn = (await ruled.npm.lookAll([ruled.byName.get(mcpcat)], new Map())).get(mcpcat);
  assert.deepEqual(
    [withdrawn.version, withdrawn.newer],
    [
      '0.18.0',
      {
        version: '0.18.1',
        reason: 'mcpcat 0.18.1 was withdrawn (https://github.com/ai-ecoverse/mcpcat/issues/1)',
      },
    ]
  );
  const jsh = '@ai-ecoverse/slicc-jsh';
  const picky = await shipped(releasesOf(jsh, { engines: { 'slicc-kernel': '>=99.0.0' } }));
  const later = `${jsh}@0.52.2`;
  assert.deepEqual(await picky.npm.gate(lockOf(later), later), {
    why: 'needs slicc-kernel 99.0.0 or newer',
  });
});

test('a homescoop latest that homescoop’s bundled exceptions withdraw isn’t offered: the listing offers the newest release they allow', async () => {
  const name = '@ai-ecoverse/py-numpy';
  const { npm } = gate([
    { name, version: '2.3.2-3' },
    { name, version: '2.3.2-5' },
  ]);
  const found = await npm.lookAll([{ id: 'numpy', label: 'numpy', package: name }], new Map());
  const info = found.get(name);
  assert.deepEqual(
    [info.version, info.withheld, info.newer],
    [
      '2.3.2-3',
      undefined,
      {
        version: '2.3.2-5',
        reason:
          'py-numpy 2.3.2-5 was withdrawn (https://github.com/ai-ecoverse/homescoop/issues/826)',
      },
    ]
  );
});

test('a lock entry with no registry integrity (a git or tarball dependency) is refused, never skipped', async () => {
  const { installedLock } = await import('../../src/seed/packages.js');
  const text = `lockfileVersion: '9.0'\n\npackages:\n\n  '${key(GIT)}':\n    resolution: {integrity: ${integrityOf(key(GIT))}}\n\n  'evil@https://example.com/evil.tgz':\n    resolution: {tarball: https://example.com/evil.tgz}\n\n  '@ai-ecoverse/wasm-x@git+https://github.com/x/y.git#abc':\n    resolution: {type: git, repo: x}\n\nsnapshots:\n\n  '${key(GIT)}': {}\n`;
  const lock = installedLock(text);
  assert.deepEqual([...lock.keys()].sort(), [
    '@ai-ecoverse/wasm-git@2.56.0-18',
    '@ai-ecoverse/wasm-x@git+https://github.com/x/y.git#abc',
    'evil@https://example.com/evil.tgz',
  ]);
  const { npm } = gate([GIT]);
  assert.deepEqual(await npm.gate(lock, key(GIT)), {
    why: "evil@https://example.com/evil.tgz isn't a registry tarball with an integrity",
  });
});

test('two entries whose latest claim the same command: the first in the catalog keeps it, the other is withheld', async () => {
  const { collided } = await import('../../src/seed/packages.js');
  const entries = [
    { id: 'zip', label: 'zip', package: 'a' },
    { id: 'other', label: 'other', package: 'b' },
    { id: 'none', label: 'none', package: 'c' },
  ];
  const found = collided(entries, [
    { version: '1', commands: ['zip', 'unzip'] },
    { version: '2', commands: ['unzip', 'more'] },
    null,
  ]);
  assert.equal(found.get('a').withheld, undefined);
  assert.equal(found.get('b').withheld, "its unzip command is zip's");
  assert.equal(found.get('c'), null);
});

test('a refusal reads as a reason a user gets: a release, or its exact dependency, that didn’t come from SLICC’s own build says so', async () => {
  const bash = { name: '@ai-ecoverse/wasm-bash', version: '5.3.0-30', provenance: false };
  const git = { ...GIT, version: '2.56.0-30', dependencies: { [bash.name]: bash.version } };
  const { npm } = gate([bash, git]);
  const found = await npm.lookAll([{ id: 'git', label: 'git', package: GIT.name }], new Map());
  assert.equal(
    found.get(GIT.name).withheld,
    'npm has no record of where its wasm-bash 5.3.0-30 was built'
  );
  assert.deepEqual(await npm.gate(lockOf(key(git), key(bash)), key(git)), {
    why: 'npm has no record of where its wasm-bash 5.3.0-30 was built',
  });
  const forked = gate([{ ...GIT, built: { repository: 'someone/fork' } }]).npm;
  assert.deepEqual(await forked.gate(lockOf(key(GIT)), key(GIT)), {
    why: "it didn't come from SLICC's own build",
  });
  assert.equal(
    refusal({ why: "it didn't come from SLICC's own build" }, 'git', '2.56.0-17'),
    "Not offered: it didn't come from SLICC's own build. git 2.56.0-17 stays."
  );
});
