import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';

const binding = '@ai-ecoverse/slicc-browsers/protected.mjs';
for (const mode of ['setup', 'decision'])
  test('the live G2 guard cannot grant access after an engine ' + mode + ' fault', async () => {
    const url = new URL('../../src/seed/guard.js?engine-fault=' + mode, import.meta.url);
    const real = JSON.stringify(import.meta.resolve(binding));
    const source =
      mode === 'setup'
        ? "throw Error('setup failed')"
        : "const is=actual(rules,origins);return {...is,url(){throw Error('decision failed')}}";
    const fault =
      'data:text/javascript,' +
      encodeURIComponent(
        `export {engine} from ${real};import {protectedOrigins as actual} from ${real};export function protectedOrigins(rules,origins){${source}}`
      );
    const hook = registerHooks({
      resolve(spec, ctx, next) {
        if (ctx.parentURL === url.href && spec === binding)
          return { url: fault, shortCircuit: true };
        return next(spec, ctx);
      },
    });
    try {
      const { guardProtected } = await import(url.href);
      let guard,
        closed = 0,
        cause;
      const raw = {
        close() {
          closed++;
        },
        send() {
          throw Error('unexpected public forward');
        },
        captureGuard(g) {
          guard = g;
        },
      };
      if (mode === 'setup') {
        assert.throws(
          () => guardProtected(raw, []),
          (error) =>
            error.message.startsWith('slicc: refused:') && error.cause?.message === 'setup failed'
        );
        assert.equal(closed, 1);
        assert.equal(guard, undefined);
        return;
      }
      const client = guardProtected(raw, []);
      client.onclose = (why) => {
        cause = why;
      };
      assert.throws(() => guard.is.url('https://ordinary.test/'), /decision failed/);
      assert.equal(closed, 1);
      assert.match(cause, /refused/);
    } finally {
      hook.deregister();
    }
  });
