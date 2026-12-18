import assert from 'node:assert/strict';
import { test } from 'node:test';
import { untested } from '../../src/seed/layer.js';
import {
  BASH,
  CDP_RELEASE,
  GIT,
  gate,
  integrityOf,
  key,
  lockOf,
  REGISTRY,
} from './npm-fixture.mjs';

test('the gate admits a homescoop release from its ladder at main, a dependency the base set locks with that integrity, a non-ai-ecoverse dependency the base set locks, and a slicc-cdp on its provenance with no certified dist-tag', async () => {
  const cdp = { name: '@ai-ecoverse/slicc-cdp', version: '1.30.13' };
  const browser = { name: '@ai-ecoverse/sliccy-browser', version: '0.1.30' };
  const { npm } = gate(
    [
      { ...GIT, dependencies: { [BASH.name]: BASH.version } },
      { ...cdp, built: CDP_RELEASE },
      {
        ...browser,
        built: {
          repository: 'ai-ecoverse/slicc-cdp',
          path: '.github/workflows/publish-sliccy-browser.yml',
        },
      },
    ],
    { tags: { [cdp.name]: { certified: '1.30.11' } } }
  );
  assert.equal(await npm.gate(lockOf(key(GIT), key(BASH), 'left-pad@1.3.0'), key(GIT)), null);
  assert.equal(await npm.gate(lockOf(key(browser), key(cdp)), key(browser)), null);
});

test('the gate refuses drift: a locked integrity that isn’t npm’s, a version npm doesn’t have, a package pnpm didn’t install', async () => {
  const { npm } = gate([GIT]);
  const swapped = lockOf([key(GIT), integrityOf('something else')]);
  assert.deepEqual(await npm.gate(swapped, key(GIT)), {
    why: "wasm-git 2.55.0-18 doesn't match npm's build",
    drift: true,
  });
  assert.deepEqual(await npm.gate(lockOf(key(GIT), '@ai-ecoverse/wasm-bash@5.3.0-99'), key(GIT)), {
    why: "npm doesn't have wasm-bash 5.3.0-99",
  });
  assert.deepEqual(await npm.gate(lockOf(key(BASH)), key(GIT)), {
    why: "pnpm didn't install wasm-git 2.55.0-18",
  });
  const changed = lockOf([`${BASH.name}@${BASH.version}`, integrityOf('forged bash')]);
  assert.match((await npm.gate(new Map([...lockOf(key(GIT)), ...changed]), key(GIT))).why, /bash/);
});

test('the gate refuses a dependency from outside ai-ecoverse unless the base set locks it', async () => {
  const { npm } = gate([GIT]);
  assert.deepEqual(await npm.gate(lockOf(key(GIT), 'left-pad@1.3.1'), key(GIT)), {
    why: "left-pad@1.3.1 isn't one of SLICC's own packages",
  });
});

test('the gate refuses a release without npm provenance, built by another repo, by another workflow, from a branch, or whose attestation names another tarball', async () => {
  const cases = [
    [{ provenance: false }, 'npm has no record of where it was built'],
    [{ built: { repository: 'someone/homescoop' } }, "it didn't come from SLICC's own build"],
    [{ built: { path: '.github/workflows/manual.yml' } }, "it didn't come from SLICC's own build"],
    [{ built: { ref: 'refs/heads/try-this' } }, "it didn't come from SLICC's own build"],
    [{ subject: integrityOf('another tarball') }, "it didn't come from SLICC's own build"],
  ];
  for (const [change, why] of cases) {
    const { npm } = gate([{ ...GIT, ...change }]);
    assert.deepEqual(await npm.gate(lockOf(key(GIT)), key(GIT)), { why }, JSON.stringify(change));
  }
  const { npm } = gate([{ ...GIT, built: { path: '.github/workflows/publish.yml' } }]);
  assert.equal(await npm.gate(lockOf(key(GIT)), key(GIT)), null, 'publish.yml is homescoop’s too');
});

test('the gate refuses a package whose publisher seven doesn’t know, and a slicc-cdp without provenance even at its certified dist-tag', async () => {
  const stranger = { name: '@ai-ecoverse/new-thing', version: '1.0.0' };
  const cdp = { name: '@ai-ecoverse/slicc-cdp', version: '1.30.13', provenance: false };
  const { npm } = gate([stranger, cdp], { tags: { [cdp.name]: { certified: '1.30.13' } } });
  assert.deepEqual(await npm.gate(lockOf(key(stranger)), key(stranger)), {
    why: 'new-thing has no publisher SLICC knows',
  });
  assert.deepEqual(await npm.gate(lockOf(key(cdp)), key(cdp)), {
    why: 'npm has no record of where it was built',
  });
});

test('the gate refuses a version npm marks deprecated, whoever built it, and admits the same release once it isn’t', async () => {
  const cdp = { name: '@ai-ecoverse/slicc-cdp', version: '1.30.13', built: CDP_RELEASE };
  const why = 'superseded; use >=1.30.25';
  for (const one of [GIT, cdp]) {
    const it = key(one);
    const { npm } = gate([{ ...one, deprecated: why }]);
    const name = one.name.slice(13);
    assert.deepEqual(await npm.gate(lockOf(it), it), {
      why: `${name} ${one.version} is deprecated on npm: ${why}`,
    });
    assert.equal(await gate([one]).npm.gate(lockOf(it), it), null, it);
  }
});

test('a throw anywhere in the check refuses, never passes: npm’s version answer, the attestation fetch, and a certs.json match whose npm answer throws', async () => {
  const it = key(GIT);
  const version = `${REGISTRY}${GIT.name}/${encodeURIComponent(GIT.version)}`;
  const attestation = `${REGISTRY}-/npm/v1/attestations/${GIT.name.replace('/', '%2f')}@${GIT.version}`;
  const sleep = async () => {};
  for (const url of [version, attestation]) {
    const { npm } = gate([GIT], { failing: new Set([url]), sleep });
    assert.deepEqual(await npm.gate(lockOf(it), it), {
      why: `couldn't check ${it} on npm (Failed to fetch)`,
    });
  }
  const entry = { id: 'git', label: 'git', package: GIT.name };
  const listing = gate([GIT], { failing: new Set([attestation]), sleep }).npm;
  const info = (await listing.lookAll([entry], new Map())).get(GIT.name);
  assert.ok(!info || info.withheld, 'a listing whose attestation fetch throws offers nothing');
  const exact = { name: '@ai-ecoverse/wasi-slicc', version: '1.44.7' };
  const at = `${REGISTRY}${exact.name}/${exact.version}`;
  const { npm } = gate([exact], { failing: new Set([at]) });
  const lock = `lockfileVersion: '9.0'\n\npackages:\n\n  '${key(exact)}':\n    resolution: {integrity: ${integrityOf(key(exact))}}\n`;
  const certs = async () => ({ [key(exact)]: { integrity: integrityOf(key(exact)) } });
  const none = async () => new Set();
  assert.deepEqual(
    await untested(lock, `lockfileVersion: '9.0'\n`, certs, none, (keys, all) =>
      npm.denied(keys, all)
    ),
    [key(exact)]
  );
});

test('a passing release whose attestation npm answers 503 or 429 at first is checked again and admitted, one npm keeps answering 503 is refused as unchecked, never as unbuilt, and its row offers nothing, a timeout is refused as unchecked too without a retry, and a 404 refuses at once as no provenance', async () => {
  const it = key(GIT);
  const attestation = `${REGISTRY}-/npm/v1/attestations/${GIT.name.replace('/', '%2f')}@${GIT.version}`;
  const entry = { id: 'git', label: 'git', package: GIT.name };
  const attests = (asked) => asked.filter(({ url }) => url === attestation).length;
  const waited = [];
  const sleep = async (ms) => {
    waited.push(ms);
  };
  for (const early of [[503], [429], [503, 502, 500]]) {
    waited.length = 0;
    const { npm, asked } = gate([GIT], { answers: new Map([[attestation, [...early]]]), sleep });
    assert.equal(await npm.gate(lockOf(it), it), null, JSON.stringify(early));
    assert.equal(attests(asked), early.length + 1, JSON.stringify(early));
    assert.deepEqual(
      waited,
      [500, 1500, 4000].slice(0, early.length),
      'it backs off before each retry'
    );
    const listing = gate([GIT], { answers: new Map([[attestation, [...early]]]), sleep }).npm;
    const info = (await listing.lookAll([entry], new Map())).get(GIT.name);
    assert.deepEqual([info?.version, info?.withheld], [GIT.version, undefined]);
  }
  const down = () => new Map([[attestation, [503, 503, 503, 503]]]);
  const kept = gate([GIT], { answers: down(), sleep });
  assert.deepEqual(await kept.npm.gate(lockOf(it), it), {
    why: `couldn't check ${it} on npm (npm answered 503)`,
  });
  assert.equal(attests(kept.asked), 4);
  const shown = await gate([GIT], { answers: down(), sleep }).npm.lookAll([entry], new Map());
  assert.equal(
    shown.get(GIT.name),
    null,
    'the row has no npm data, so it offers nothing and shows Retry'
  );
  const late = Object.assign(new Error('The operation was aborted due to timeout'), {
    name: 'TimeoutError',
  });
  const slow = gate([GIT], { answers: new Map([[attestation, [late]]]), sleep });
  assert.deepEqual(await slow.npm.gate(lockOf(it), it), {
    why: `couldn't check ${it} on npm (The operation was aborted due to timeout)`,
  });
  assert.equal(attests(slow.asked), 1, 'a timeout is not retried');
  const gone = gate([GIT], { answers: new Map([[attestation, [404]]]), sleep });
  assert.deepEqual(await gone.npm.gate(lockOf(it), it), {
    why: 'npm has no record of where it was built',
  });
  assert.equal(attests(gone.asked), 1);
});

test('homescoop’s certification exceptions deny: the bundled copy always, the live one too, and a live file can never grant', async () => {
  const numpy = { name: '@ai-ecoverse/py-numpy', version: '2.3.2-5' };
  const fresh = { name: '@ai-ecoverse/py-numpy', version: '2.5.4-1' };
  const denied =
    'py-numpy 2.3.2-5 was withdrawn (https://github.com/ai-ecoverse/homescoop/issues/826)';
  const empty = { schema: 1, entries: [] };
  for (const live of [null, empty, { schema: 2, entries: 'everything is fine' }]) {
    const { npm } = gate([numpy], { live });
    assert.deepEqual(await npm.gate(lockOf(key(numpy)), key(numpy)), { why: denied });
  }
  const ruling = {
    package: fresh.name,
    versions: [fresh.version],
    verdict: 'fail',
    issue: 'https://github.com/ai-ecoverse/homescoop/issues/9999',
  };
  const { npm } = gate([fresh], { live: { schema: 1, entries: [ruling] } });
  assert.deepEqual(await npm.gate(lockOf(key(fresh)), key(fresh)), {
    why: 'py-numpy 2.5.4-1 was withdrawn (https://github.com/ai-ecoverse/homescoop/issues/9999)',
  });
  const quiet = gate([fresh]);
  assert.equal(await quiet.npm.gate(lockOf(key(fresh)), key(fresh)), null, 'live unreachable');
});

test('an exception’s requires must be met by what the lock and the base set pin, and a release whose engines reject seven’s kernel is refused', async () => {
  const live = {
    schema: 1,
    entries: [
      {
        package: GIT.name,
        range: '>=2.55.0-18',
        verdict: 'requires',
        requires: { [BASH.name]: '>=5.3.0-20' },
        issue: 'https://github.com/ai-ecoverse/homescoop/issues/1',
      },
    ],
  };
  const { npm } = gate([GIT], { live });
  assert.deepEqual(await npm.gate(lockOf(key(GIT), key(BASH)), key(GIT)), {
    why: 'wasm-git 2.55.0-18 needs wasm-bash 5.3.0-20 or newer (https://github.com/ai-ecoverse/homescoop/issues/1)',
  });
  const picky = gate([{ ...GIT, engines: { 'slicc-kernel': '>=1.200.0' } }]);
  assert.deepEqual(await picky.npm.gate(lockOf(key(GIT)), key(GIT)), {
    why: 'needs slicc-kernel 1.200.0 or newer',
  });
});
