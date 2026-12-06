import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdtempDisposableSync, readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import set from '@ai-ecoverse/slicc-browsers/guard-vectors.json' with { type: 'json' };

import { linkContexts } from './guard-link-contexts.mjs';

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
export const run = (vectors, options) => execute(vectors, { ...options, linkContexts });
