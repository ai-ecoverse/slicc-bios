import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { redacting } from '../../src/seed/guard.js';

const alias = '@ai-ecoverse/slicc-browsers-engine/protected.mjs';
test('each scrub pass checks a repeated URL once, without retaining its verdict for a later pass', () => {
  const u = 'https://ordinary.example/';
  let reject = false;
  const calls = [];
  const scrub = redacting({
    url(value) {
      calls.push(value);
      return value === u && reject;
    },
  });
  const body = { title: (u + 'page ').repeat(100) };
  assert.deepEqual(scrub(body).params, body);
  assert.equal(calls.filter((v) => v === u).length, 1);
  reject = true;
  assert.ok(!scrub(body).params.title.includes('/page'));
  assert.equal(calls.filter((v) => v === u).length, 2);
});

test('bindings are reused only for the same policy; successful authority verdicts are bounded and separate by read mode', async () => {
  const url = new URL('../../src/seed/guard.js?count-engine', import.meta.url);
  const module =
    'data:text/javascript,' +
    encodeURIComponent(
      `import {protectedOrigins as real} from ${JSON.stringify(import.meta.resolve(alias))};export const setups=[],urls=[];export function protectedOrigins(rules,origins){setups.push(origins);const m=real(rules,origins);return {...m,url(u,o){urls.push([u,!!o?.readOnly]);return m.url(u,o)}}}`
    );
  const hooks = registerHooks({
    resolve(spec, ctx, next) {
      if (spec === alias && ctx.parentURL === url.href) return { url: module, shortCircuit: true };
      return next(spec, ctx);
    },
  });
  try {
    const { protection } = await import(url.href);
    const { urls, setups } = await import(module);
    const one = protection(['https://own.test']);
    const other = protection(['https://different.test']);
    const same = protection(['https://own.test']);
    assert.equal(setups.length, 2);
    assert.equal(one.url('https://own.test/path'), true);
    assert.equal(same.url('https://own.test/new'), true);
    assert.equal(other.url('https://own.test/path'), false);
    assert.equal(one.url('https://own.test/path', { readOnly: true }), true);
    assert.equal(same.url('https://own.test/new', { readOnly: true }), true);
    assert.deepEqual(urls, [
      ['https://own.test', false],
      ['https://own.test', false],
      ['https://own.test', true],
    ]);
    assert.equal(one.url('https://ordinary.test/start'), false);
    assert.equal(
      one.url(
        'https://ordinary.test/authorize?redirect_uri=https%3A%2F%2Fwww.sliccy.ai%2Fauth%2Fcallback'
      ),
      true,
      'a cached ordinary authority cannot suppress the full-URL callback decision'
    );
    assert.equal(one.url('https://seven.sliccy.ai:65536/', { readOnly: true }), false);
    assert.ok(!urls.some(([u]) => u.includes('65536')));
    const before = urls.length;
    for (let i = 0; i < 140; i++) one.url('https://h' + i + '.example/');
    one.url('https://own.test/again');
    assert.equal(urls.length - before, 141, 'older authority entries are evicted');
  } finally {
    hooks.deregister();
  }
});
