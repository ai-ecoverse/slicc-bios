import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { env } from 'node:process';
import { test } from 'node:test';
import { publishSeven, releaseVersion } from '../../edge/publish.mjs';
import { OS_RELEASE } from '../../edge/release.mjs';
import { checkout, tree as scratch, step } from './publish-tree.mjs';
import { cloudflare, TOKEN, VERSION } from './seven-publish-fixture.mjs';

for (const name of Object.keys(env)) if (name.startsWith('GIT_')) delete env[name];

function released(t, version) {
  t.after(() => {
    env.RELEASE_VERSION = VERSION;
  });
  env.RELEASE_VERSION = version;
}

async function repository(t, tags) {
  const made = await checkout(t);
  const git = (...args) =>
    execFileSync('git', args, {
      cwd: made.dir,
      stdio: 'pipe',
      env: { ...env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
    });
  const commit = (message) =>
    git(
      ...['-c', 'user.name=Test', '-c', 'user.email=test@example.com'],
      ...['commit', '-q', '--allow-empty', '-m', message]
    );
  git('init', '-q');
  commit('older');
  git('tag', 'v9.9.9');
  commit('released');
  for (const tag of tags) git('tag', tag);
  return made;
}

test('a release run again, where semantic-release leaves package.json alone, still names the released version', async (t) => {
  released(t, '3.25.0');
  const { src: root } = await scratch(t);
  const r2 = cloudflare();
  await publishSeven({ token: TOKEN, fetcher: r2.fetcher, root });
  assert.match(r2.bucket.get(`seven/${OS_RELEASE}`), /^VERSION_ID=3\.25\.0$/m);
});

test('without RELEASE_VERSION a release is named by the newest v* tag on its commit, not by an older commit’s', async (t) => {
  released(t, '');
  const { dir } = await repository(t, ['v3.9.0', 'v3.25.0', 'z4.0.0']);
  assert.equal(releaseVersion(dir), '3.25.0');
});

test('a commit without a v* tag, or version 0.0.0, isn’t published, and nothing at all is requested', async (t) => {
  const vars = { SLICC_BIOS_DEPLOY_TOKEN: TOKEN };
  const untagged = await repository(t, []);
  const zero = await repository(t, ['v0.0.0']);
  for (const [made, version, reason] of [
    [untagged, '', /RELEASE_VERSION is not set and no v\* tag points at this commit/],
    [zero, '', /0\.0\.0 isn't a release's version/],
    [untagged, '0.0.0', /0\.0\.0 isn't a release's version/],
  ]) {
    released(t, version);
    assert.throws(() => releaseVersion(made.dir), reason);
    const run = await step(made, 'node edge/publish.mjs main', {
      vars: { ...vars, RELEASE_VERSION: version },
    });
    assert.equal(run.status, 1);
    assert.match(run.stderr, new RegExp(`publish refused: ${reason.source}`));
    assert.deepEqual(run.requests, []);
  }
});
