import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

export const TWO = 'export default "version two";\n';
export const NO_PROGRESS = /^The install made no progress for \d+ s\. Try again\.$/;

export function shorter(limits) {
  registerHooks({
    load(url, context, next) {
      const loaded = next(url, context);
      if (!url.endsWith('/src/seed/limits.js')) return loaded;
      const source = Object.entries(limits).reduce(
        (text, [name, value]) => text.replace(new RegExp(`(${name} = )\\d+`), `$1${value}`),
        String(loaded.source)
      );
      return { ...loaded, source };
    },
  });
}

export async function installed() {
  const release = await import('./installer-release-fixture.mjs');
  const lending = await import('./lend-fixture.mjs');
  const v1 = await release.pack('waits', '1.0.0', { 'index.js': 'export default "one";\n' });
  const v2 = await release.pack('waits', '2.0.0', { 'index.js': TWO });
  const { ledger } = await release.profile();
  lending.reset();
  const kept = new Map();
  globalThis.localStorage = {
    setItem: (key, value) => kept.set(key, value),
    getItem: (key) => kept.get(key) ?? null,
    removeItem: (key) => kept.delete(key),
  };
  assert.equal((await lending.tab('packages', release.deploy(v1))).error, undefined);
  const whole = async (pkg) => {
    assert.deepEqual(await release.filesOf(pkg), pkg.files);
    const { integrity } = await ledger.source('node_modules/waits');
    assert.equal(integrity, pkg.entry.integrity);
  };
  return { ...release, ...lending, v1, v2, whole };
}
