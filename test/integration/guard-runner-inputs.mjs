import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempDisposableSync, readFileSync, writeFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

if (!process.env.NODE_TEST_CONTEXT) throw new Error('BIOS runner overlay is a node:test fixture');

const published = new URL(import.meta.resolve('@ai-ecoverse/slicc-browsers/package.json'));
const fixture = new URL('./fixtures/overlay-chrome159-1.46.0/', import.meta.url);
const revision = 'df082ee01099a4a57108d88c9db23fa7b2d7640a';
const runner = 'guard-runner.mjs';
const helper = 'unparseable-url.mjs';
const manifest = checkedBytes(
  'producer MANIFEST',
  readFileSync(new URL('MANIFEST', fixture)),
  'fb980c93b6c3da3c7eeb988b337c8284ba986e34a03ae7b0c8984d1eac99d18a'
).toString();
const [base, fix, ...entries] = manifest.trimEnd().split('\n');
if (
  base !== 'base package: @ai-ecoverse/slicc-browsers 1.46.0' ||
  fix !== `source of fix: ai-ecoverse/slicc-browsers ${revision} (PR 583)`
) {
  throw new Error(
    'runner fixture manifest does not identify the expected base and source revision'
  );
}
const hashes = new Map(entries.map((entry) => entry.split('  ').reverse()));

export function checkedBytes(label, bytes, expected) {
  const actual = createHash('sha256').update(bytes).digest('hex');
  if (actual !== expected) throw new Error(`${label}: expected SHA-256 ${expected}, got ${actual}`);
  return bytes;
}

export function requireRunnerPin({ name, version }) {
  if (name !== '@ai-ecoverse/slicc-browsers' || version !== '1.46.0') {
    throw new Error(
      `runner fixture requires @ai-ecoverse/slicc-browsers@1.46.0, got ${name}@${version}; retire the 1.46.0 adapter when the producer fix is pinned`
    );
  }
}

export function readRunnerInputs() {
  requireRunnerPin(JSON.parse(readFileSync(published)));
  return Object.fromEntries(
    [runner, helper].map((file) => [
      file,
      checkedBytes(
        `base ${file}`,
        readFileSync(new URL(file, published)),
        hashes.get(`base ${file}`)
      ),
    ])
  );
}

function apply(dir, patch, digest) {
  const input = checkedBytes(patch.pathname.split('/').at(-1), readFileSync(patch), digest);
  try {
    execFileSync('git', ['apply', '-'], { cwd: dir, input, stdio: 'pipe', timeout: 10_000 });
  } catch {
    throw new Error(
      `runner fixture: git could not apply the checked hunks of ${patch.pathname.split('/').at(-1)}`
    );
  }
}

export async function loadFixtureRunner(kind) {
  if (kind !== 'standard' && kind !== 'link')
    throw new Error('expected a standard or link fixture');
  const inputs = readRunnerInputs();
  using dir = mkdtempDisposableSync(join(tmpdir(), 'bios-guard-runner-'));
  const copy = join(dir.path, runner);
  writeFileSync(copy, inputs[runner]);
  apply(dir.path, new URL('guard-runner.patch', fixture), hashes.get('guard-runner.patch'));
  let source = checkedBytes(`result ${runner}`, readFileSync(copy), hashes.get(`result ${runner}`));
  const sibling = checkedBytes(
    `result ${helper}`,
    readFileSync(new URL(`${helper}.fixture`, fixture)),
    hashes.get(`result ${helper}`)
  );
  if (kind === 'link') {
    apply(
      dir.path,
      new URL('./fixtures/link-context/runner-1.46.0.patch', import.meta.url),
      'e85d6de9318e19db1c09ccbdb0c3dfbc7d9acaf953fabc37ec62ed0b6228ceb0'
    );
    source = checkedBytes(
      'BIOS link result',
      readFileSync(copy),
      'bfca6e759812fbf2ab1da33fc6def693c90bedea9d2eeb99248ecda4df369faa'
    );
  }
  const entry = new URL(import.meta.resolve('@ai-ecoverse/slicc-browsers/guard-runner'));
  if (entry.href !== new URL(runner, published).href) throw new Error('unexpected runner export');
  entry.searchParams.set('bios-fixture', `${revision}-${kind}`);
  const relative = new URL(helper, entry);
  relative.search = entry.search;
  const sources = new Map([
    [entry.href, source],
    [relative.href, sibling],
  ]);
  const loaded = new Set();
  const hook = registerHooks({
    resolve(specifier, context, next) {
      if (context.parentURL === entry.href && specifier === `./${helper}`) {
        return { url: relative.href, shortCircuit: true };
      }
      return next(specifier, context);
    },
    load(url, context, next) {
      if (!sources.has(url)) return next(url, context);
      loaded.add(url);
      return { format: 'module', source: sources.get(url), shortCircuit: true };
    },
  });
  try {
    const module = await import(entry.href);
    for (const url of sources.keys()) {
      if (!loaded.has(url))
        throw new Error(
          `cached or bypassed ${kind} fixture: ${new URL(url).pathname.split('/').at(-1)} was not loaded`
        );
    }
    return module;
  } finally {
    hook.deregister();
  }
}
