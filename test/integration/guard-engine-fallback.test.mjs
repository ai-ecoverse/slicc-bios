import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';

const binding = '@ai-ecoverse/slicc-browsers/protected.mjs';
const alias = '@ai-ecoverse/slicc-browsers-engine/protected.mjs';
const data = (source) => 'data:text/javascript,' + encodeURIComponent(source);

for (const mode of ['init', 'call', 'both'])
  test('engine ' + mode + ' failure uses the main verdict or refuses', async () => {
    const guard = new URL('../../src/seed/guard.js', import.meta.url);
    guard.searchParams.set('fault', mode);
    const failing = data(
      `export const calls=[]; export function protectedOrigins(){calls.push('init'); ${mode === 'init' ? "throw Error('initialization unavailable')" : "return Object.fromEntries(['url','storageKey','cookieDomain','extensionFrame'].map(op=>[op,()=>{calls.push(op);throw Error('decision unavailable')}]))"}}`
    );
    const hooks = registerHooks({
      resolve(spec, ctx, next) {
        if (
          ctx.parentURL === guard.href &&
          (spec === alias || (mode === 'both' && spec === binding))
        )
          return { url: failing, shortCircuit: true };
        return next(spec, ctx);
      },
    });
    try {
      const { protection } = await import(guard.href);
      const matcher = protection(['https://own.test', 'chrome-extension://own.test']);
      for (const [op, ordinary, protectedValue] of [
        ['url', 'https://ordinary.test/page', 'https://own.test/path'],
        ['storageKey', 'https://ordinary.test/key', 'https://seven.sliccy.ai/key'],
        ['cookieDomain', '.ordinary.test', '.own.test'],
        ['extensionFrame', 'chrome-extension://own.test/p', 'chrome-extension://other.test/p'],
      ]) {
        assert.equal(
          matcher[op](ordinary),
          mode === 'both',
          op + ': unknown after two failures must refuse'
        );
        assert.equal(
          matcher[op](protectedValue),
          true,
          op + ': a failing engine must not open a protected input'
        );
      }
      assert.equal(matcher.url('https://ordinary.test/', { readOnly: true }), mode === 'both');
      const { calls } = await import(failing);
      assert.ok(calls.includes('init'));
      if (mode !== 'init')
        for (const op of ['url', 'storageKey', 'cookieDomain', 'extensionFrame'])
          assert.ok(calls.includes(op), op);
    } finally {
      hooks.deregister();
    }
  });
