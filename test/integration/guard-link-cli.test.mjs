import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempDisposableSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

test('an overridden link CLI cannot inherit the bundled C4 zone wildcard exception', async (t) => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'guard-link-cli-'));
  const stub = join(dir.path, 'slicc');
  writeFileSync(stub, '#!/bin/sh\n[ "$1" = --version ] && echo 1.69.5\n', { mode: 0o700 });
  t.mock.property(process, 'env', { ...process.env, SLICC_CLI: stub });
  const { CLI } = await import('./linked-node.mjs');
  const { known } = await import('./guard-known.mjs');
  assert.equal(CLI, stub);
  assert.equal(execFileSync(CLI, ['--version'], { encoding: 'utf8' }).trim(), '1.69.5');

  const parent = {
    'refused.3': true,
    'refused.4': true,
    'refused.8': false,
    loaded: false,
    errorFrame: false,
  };
  const row = {
    id: 'C4.static-same-site',
    transport: 'link',
    target: 'seven',
    variant: 'prompt',
    control: 'fail',
    guarded: 'fail',
    live: 'pass',
    errors: [],
    observations: {
      control: { ...parent, frameOnDest: 'incomplete' },
      guarded: { ...parent, frameOnDest: false },
    },
    why: 'control loaded: got false, want true; errorFrame: got false, want true; incomplete: control frameOnDest: snapshot evidence not observed within 5000ms',
  };
  assert.equal(known(row), null);
});
