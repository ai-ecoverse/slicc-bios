import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdtempDisposableSync, readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import set from '@ai-ecoverse/slicc-browsers/guard-vectors.json' with { type: 'json' };

import { traceJarReads } from './guard-jar-reads.mjs';
import { linkContexts } from './guard-link-contexts.mjs';
import { requireLinkPair } from './guard-link-launch.mjs';

async function linkRunner() {
  assert.equal(set.setVersion, '1.60.0', 'recheck the link fixture patch when the runner changes');
  const runner = new URL(import.meta.resolve('@ai-ecoverse/slicc-browsers/guard-runner'));
  using dir = mkdtempDisposableSync(join(tmpdir(), 'bios-link-runner-'));
  const copy = join(dir.path, 'guard-runner.mjs');
  copyFileSync(runner, copy);
  const patch = new URL('fixtures/link-context/runner-1.60.0.patch', import.meta.url);
  execFileSync('git', ['apply', fileURLToPath(patch)], { cwd: dir.path });
  runner.searchParams.set('fixture', 'link-context');
  const hook = registerHooks({
    load(url, context, next) {
      if (url !== runner.href) return next(url, context);
      return { format: 'module', source: readFileSync(copy, 'utf8'), shortCircuit: true };
    },
  });
  try {
    return await import(runner.href);
  } finally {
    hook.deregister();
  }
}

const { run: execute } = await linkRunner();

export function run(vectors, { jarReads, ...options }) {
  const caps = options.capabilities;
  const contexts = Array.isArray(caps) ? caps.includes('browserContexts') : caps?.browserContexts;
  return execute(vectors, {
    ...options,
    linkContexts,
    async clientFactory(configuration) {
      const { vector } = configuration;
      const exclusiveLink =
        contexts === true && !vector.defaultContext && vector.id === 'X1.after-exit';
      const bundle = await options.clientFactory({ ...configuration, exclusiveLink });
      const linkPairLive = requireLinkPair(bundle, exclusiveLink);
      const unguarded =
        jarReads && vector.id === 'C10.cookie-plant'
          ? traceJarReads(bundle.unguarded, jarReads)
          : bundle.unguarded;
      return { ...bundle, unguarded, exclusiveLink, linkPairLive };
    },
  });
}
