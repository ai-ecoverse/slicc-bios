import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

const AGENT = new URL('../../src/packages/agent/', import.meta.url);
const HOUR = 60 * 60 * 1000;

async function checkReleaseAge(
  project,
  { fetcher = fetch, now = Date.now(), timeout = 15000 } = {}
) {
  const workspace = await readFile(new URL('pnpm-workspace.yaml', project), 'utf8');
  const gate = workspace.match(/^minimumReleaseAge: (\d+)\s*$/m);
  assert.ok(gate, 'agent workspace must declare minimumReleaseAge in minutes');
  const minimum = Number(gate[1]) * 60 * 1000 + HOUR;
  const lock = await readFile(new URL('pnpm-lock.yaml', project), 'utf8');
  const section = lock.match(/^packages:\n([\s\S]*?)(?=^\S|(?![\s\S]))/m)?.[1];
  assert.ok(section, 'agent lockfile must contain a packages section');
  const packages = new Map();
  const own = [];
  let current = null;
  for (const line of section.split('\n')) {
    if (/^ {2}\S/.test(line)) {
      const entry = line.match(
        /^ {2}'?((?:@[^/\s]+\/)?[^@'\s]+)@(\d+\.\d+\.\d+(?:-[\w.-]+)?(?:\+[\w.-]+)?)'?:$/
      );
      assert.ok(entry, `unsupported agent lockfile entry: ${line}`);
      const [, name, version] = entry;
      current = null;
      if (name.startsWith('@ai-ecoverse/')) {
        current = { name, version, integrity: null };
        own.push(current);
        continue;
      }
      if (!packages.has(name)) packages.set(name, new Set());
      packages.get(name).add(version);
      continue;
    }
    const integrity = line.match(/^ {4}resolution: \{integrity: (\S+?)\}$/);
    if (current && integrity) current.integrity = integrity[1];
  }
  assert.ok(packages.size || own.length, 'agent lockfile must contain packages');
  const young = [];
  const errors = [];
  const lookup = async (name) => {
    const response = await fetcher(`https://registry.npmjs.org/${encodeURIComponent(name)}`, {
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(timeout),
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return response.json();
  };
  if (!packages.size) {
    for (const { name, version, integrity } of own) {
      try {
        assert.ok(integrity, `${name}@${version} has no integrity in the agent lockfile`);
        const manifest = (await lookup(name)).versions?.[version];
        if (!manifest) throw new Error(`no manifest for ${version}`);
        if (manifest.dist?.integrity !== integrity)
          throw new Error(`${version}'s published integrity isn't the locked ${integrity}`);
        const third = ['dependencies', 'optionalDependencies']
          .flatMap((field) => Object.keys(manifest[field] ?? {}))
          .filter((one) => !one.startsWith('@ai-ecoverse/'));
        if (third.length)
          throw new Error(`${version} depends on ${third.join(', ')}, which the lockfile lacks`);
      } catch (error) {
        errors.push(`${name}: ${error.message}`);
      }
    }
    assert.equal(
      errors.length,
      0,
      [
        'An agent lockfile without third-party packages must lock only @ai-ecoverse releases whose published manifests, at the locked integrity, depend on no third-party package.',
        ...errors.sort(),
      ].join('\n')
    );
    return { bundled: own.map(({ name, version }) => `${name}@${version}`) };
  }
  const queue = [...packages];
  async function worker() {
    while (queue.length) {
      const [name, versions] = queue.shift();
      try {
        const packument = await lookup(name);
        for (const version of versions) {
          const published = packument.time?.[version];
          const at = typeof published === 'string' ? Date.parse(published) : NaN;
          if (!Number.isFinite(at)) throw new Error(`missing or invalid time[${version}]`);
          const ready = at + minimum;
          if (now < ready) {
            young.push(
              `${name}@${version}: published ${published}; old enough ${new Date(ready).toISOString()} (including one-hour margin)`
            );
          }
        }
      } catch (error) {
        errors.push(`${name}: registry lookup failed: ${error.message}`);
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(6, queue.length) }, () => worker()));
  assert.equal(
    errors.length + young.length,
    0,
    [
      `Agent dependencies must clear minimumReleaseAge=${gate[1]} minutes plus one hour.`,
      ...errors.sort(),
      ...young.sort(),
    ].join('\n')
  );
  return { checked: [...packages.keys()].sort() };
}

test('shipped agent dependencies clear the workspace release-age gate before beta and owner-pin resolution', {
  timeout: 600000,
}, async (t) => {
  const result = await checkReleaseAge(AGENT);
  t.diagnostic(
    result.bundled
      ? `no third-party packages in the lockfile; their absence is the published manifests of ${result.bundled.join(', ')}`
      : `${result.checked.length} third-party packages clear the gate`
  );
});

const BUNDLED_LOCK = `lockfileVersion: '9.0'
packages:
  '@ai-ecoverse/agent@1.0.0':
    resolution: {integrity: sha512-agent}
  '@ai-ecoverse/kernel@2.0.0':
    resolution: {integrity: sha512-kernel}
snapshots:
  '@ai-ecoverse/agent@1.0.0': {}
`;

const published = (versions) => async (url) => {
  const name = decodeURIComponent(new URL(url).pathname.slice(1));
  if (!versions[name]) return { ok: false, status: 404 };
  return { ok: true, json: async () => ({ versions: versions[name] }) };
};

test('an agent lockfile with no third-party packages passes the release-age gate only when every locked @ai-ecoverse release is published at its locked integrity and depends on no third-party package', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'agent-release-age-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const project = pathToFileURL(`${directory}/`);
  await writeFile(new URL('pnpm-workspace.yaml', project), 'minimumReleaseAge: 60\n');
  const lock = new URL('pnpm-lock.yaml', project);
  await writeFile(lock, BUNDLED_LOCK);
  const genuine = {
    '@ai-ecoverse/agent': {
      '1.0.0': {
        dist: { integrity: 'sha512-agent' },
        peerDependencies: { '@ai-ecoverse/kernel': '^2' },
        devDependencies: { typebox: '1.0.0' },
      },
    },
    '@ai-ecoverse/kernel': { '2.0.0': { dist: { integrity: 'sha512-kernel' } } },
  };
  assert.deepEqual(await checkReleaseAge(project, { fetcher: published(genuine) }), {
    bundled: ['@ai-ecoverse/agent@1.0.0', '@ai-ecoverse/kernel@2.0.0'],
  });
  const agent = (manifest) => ({
    ...genuine,
    '@ai-ecoverse/agent': { '1.0.0': { dist: { integrity: 'sha512-agent' }, ...manifest } },
  });
  await assert.rejects(
    checkReleaseAge(project, {
      fetcher: published(agent({ dependencies: { typebox: '1.0.0', '@ai-ecoverse/x': '1' } })),
    }),
    /@ai-ecoverse\/agent: 1\.0\.0 depends on typebox, which the lockfile lacks/
  );
  await assert.rejects(
    checkReleaseAge(project, {
      fetcher: published(agent({ optionalDependencies: { yaml: '2.0.0' } })),
    }),
    /1\.0\.0 depends on yaml/
  );
  await assert.rejects(
    checkReleaseAge(project, {
      fetcher: published(agent({ dist: { integrity: 'sha512-other' } })),
    }),
    /@ai-ecoverse\/agent: 1\.0\.0's published integrity isn't the locked sha512-agent/
  );
  await assert.rejects(
    checkReleaseAge(project, { fetcher: published({ ...genuine, '@ai-ecoverse/kernel': {} }) }),
    /@ai-ecoverse\/kernel: no manifest for 2\.0\.0/
  );
  await assert.rejects(
    checkReleaseAge(project, { fetcher: async () => ({ ok: false, status: 503 }) }),
    /@ai-ecoverse\/agent: HTTP 503/
  );
  await writeFile(lock, BUNDLED_LOCK.replace('{integrity: sha512-kernel}', '{}'));
  await assert.rejects(
    checkReleaseAge(project, { fetcher: published(genuine) }),
    /@ai-ecoverse\/kernel@2\.0\.0 has no integrity in the agent lockfile/
  );
  await writeFile(lock, "lockfileVersion: '9.0'\npackages:\n\nsnapshots:\n");
  await assert.rejects(
    checkReleaseAge(project, { fetcher: published(genuine) }),
    /agent lockfile must contain packages$/
  );
  await writeFile(lock, `${BUNDLED_LOCK.split('snapshots:')[0]}  not a lock entry\nsnapshots:\n`);
  await assert.rejects(
    checkReleaseAge(project, { fetcher: published(genuine) }),
    /unsupported agent lockfile entry/
  );
});

test('agent release-age gate uses the workspace file and registry publish times without the network', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'agent-release-age-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const project = pathToFileURL(`${directory}/`);
  const workspace = new URL('pnpm-workspace.yaml', project);
  await writeFile(
    workspace,
    "minimumReleaseAge: 120\nminimumReleaseAgeExclude:\n  - '@ai-ecoverse/*'\n"
  );
  await writeFile(
    new URL('pnpm-lock.yaml', project),
    `lockfileVersion: '9.0'
packages:
  '@ai-ecoverse/young@1.0.0':
    resolution: {}
  '@third/young@2.0.0-beta.1':
    resolution: {}
  old@1.0.0:
    resolution: {}
  old@2.0.0:
    resolution: {}
snapshots:
  ignored@1.0.0: {}
`
  );
  const now = Date.parse('2026-11-04T12:00:00.000Z');
  const requested = [];
  const fetcher = async (url, { signal }) => {
    assert.ok(signal instanceof AbortSignal);
    const name = decodeURIComponent(new URL(url).pathname.slice(1));
    requested.push(name);
    assert.ok(!name.startsWith('@ai-ecoverse/'));
    return {
      ok: true,
      json: async () => ({
        time:
          name === 'old'
            ? { '1.0.0': '2020-01-01T00:00:00.000Z', '2.0.0': '2020-01-02T00:00:00.000Z' }
            : { '2.0.0-beta.1': '2026-11-04T09:30:00.000Z' },
      }),
    };
  };
  await assert.rejects(
    checkReleaseAge(project, { fetcher, now }),
    /@third\/young@2\.0\.0-beta\.1: published 2026-11-04T09:30:00.000Z; old enough 2026-11-04T12:30:00.000Z/
  );
  assert.deepEqual(requested.sort(), ['@third/young', 'old']);
  await checkReleaseAge(project, { fetcher, now: now + HOUR / 2 });
  await writeFile(workspace, 'minimumReleaseAge: 60\n');
  await checkReleaseAge(project, { fetcher, now });
  await assert.rejects(
    checkReleaseAge(project, { fetcher: async () => ({ ok: false, status: 503 }), now }),
    /registry lookup failed: HTTP 503/
  );
  await assert.rejects(
    checkReleaseAge(project, { fetcher: async () => ({ ok: true, json: async () => ({}) }), now }),
    /missing or invalid time/
  );
  await assert.rejects(
    checkReleaseAge(project, {
      fetcher: async () => {
        throw new Error('request timed out');
      },
      now,
    }),
    /registry lookup failed: request timed out/
  );
});

test('agent registry lookups bound concurrency and abort on timeout', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'agent-release-age-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const project = pathToFileURL(`${directory}/`);
  await writeFile(new URL('pnpm-workspace.yaml', project), 'minimumReleaseAge: 60\n');
  await writeFile(
    new URL('pnpm-lock.yaml', project),
    `packages:\n${Array.from({ length: 14 }, (_, i) => `  package-${i}@1.0.0:\n    resolution: {}`).join('\n')}\n`
  );
  let active = 0;
  let peak = 0;
  let calls = 0;
  await checkReleaseAge(project, {
    fetcher: async () => {
      calls += 1;
      active += 1;
      peak = Math.max(peak, active);
      await Promise.resolve();
      active -= 1;
      return { ok: true, json: async () => ({ time: { '1.0.0': '2020-01-01T00:00:00.000Z' } }) };
    },
  });
  assert.equal(calls, 14);
  assert.equal(peak, 6);
  await assert.rejects(
    checkReleaseAge(project, {
      timeout: 5,
      fetcher: async (_url, { signal }) => {
        await setTimeout(1000, undefined, { signal });
        assert.fail('registry request should have been aborted');
      },
    }),
    /registry lookup failed: The operation was aborted/
  );
});
