import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { SIGN_IN_CLIENTS } from '../../src/seed/adobe.js';
import { redacting } from '../../src/seed/guard.js';
import { errorFrame, flush, plainFrame, protocol } from './guard-ordering-fixture.mjs';

const alias = '@ai-ecoverse/slicc-browsers/protected.mjs';
test('each scrub pass checks a repeated URL once, without retaining its verdict for a later pass', () => {
  const u = 'https://ordinary.example/';
  let reject = false;
  const calls = [];
  const scrub = redacting({
    url(value, options) {
      calls.push([value, !!options?.readOnly]);
      return value === u && reject;
    },
  });
  const body = { title: (u + 'page ').repeat(100) };
  assert.deepEqual(scrub(body).params, body);
  assert.equal(calls.filter(([v, mode]) => v === u && !mode).length, 1);
  reject = true;
  assert.ok(!scrub(body).params.title.includes('/page'));
  assert.equal(calls.filter(([v, mode]) => v === u && !mode).length, 2);
});

async function counted(t) {
  const url = new URL(
    '../../src/seed/guard.js?count-engine=' + encodeURIComponent(t.name),
    import.meta.url
  );
  const module =
    'data:text/javascript,' +
    encodeURIComponent(
      `export {engine} from ${JSON.stringify(import.meta.resolve(alias))};import {protectedOrigins as real} from ${JSON.stringify(import.meta.resolve(alias))};export const setups=[],urls=[],classes=[];export function protectedOrigins(rules,origins){setups.push(origins);const m=real(rules,origins);return {...m,url(u,o){urls.push([u,!!o?.readOnly]);return m.url(u,o)},frameClass(f){classes.push("frame");return m.frameClass(f)},targetClass(f){classes.push("target");return m.targetClass(f)}}}`
    );
  const hooks = registerHooks({
    resolve(spec, ctx, next) {
      if (spec === alias && ctx.parentURL === url.href) return { url: module, shortCircuit: true };
      return next(spec, ctx);
    },
  });
  t.after(() => hooks.deregister());
  const { protection, guardProtected } = await import(url.href);
  const base = await import(module);
  base.setups.length = base.urls.length = base.classes.length = 0;
  return { ...base, protection, guardProtected };
}

test('bindings are reused only for the same policy; successful authority verdicts are bounded and separate by read mode', async (t) => {
  const { protection, urls, setups } = await counted(t);
  const one = protection(['https://own.test']);
  const other = protection(['https://different.test']);
  const same = protection(['https://own.test']);
  assert.equal(setups.length, 2);
  urls.length = 0;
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
  const invalid = 'https://seven.sliccy.ai:65536/';
  const direct = (await import(alias)).protectedOrigins(
    (await import('@ai-ecoverse/slicc-browsers/catalog.json', { with: { type: 'json' } })).default
      .protectedOrigins,
    ['https://own.test']
  );
  assert.equal(one.url(invalid, { readOnly: true }), direct.url(invalid, { readOnly: true }));
  assert.ok(
    urls.some(([u]) => u === invalid),
    'an invalid authority is checked as a whole URL, never as a memoized origin'
  );
  const before = urls.length;
  for (let i = 0; i < 140; i++) one.url('https://h' + i + '.example/');
  one.url('https://own.test/again');
  assert.equal(urls.length - before, 141, 'older authority entries are evicted');
});

test('snapshot document checks reuse only identical engine facts, not a previous command admission', async (t) => {
  const { classes, protection } = await counted(t);
  const url = 'https://ordinary.invalid/doc';
  const guard = protection(['https://extra.invalid'], { documentRevision: () => 0 });
  const doc = { id: 'root', loaderId: 'first', url, securityOrigin: 'https://ordinary.invalid' };
  for (let i = 0; i < 100; i++) {
    assert.equal(guard.frame({ ...doc }), false);
    assert.equal(guard.target({ ...doc, type: 'page' }), false);
  }
  assert.deepEqual(classes, ['frame', 'target']);
  assert.equal(guard.target(), guard.targetClass({}).protected, 'missing facts go to the engine');
  for (const field of [
    'id',
    'targetId',
    'loaderId',
    'type',
    'documentURL',
    'contextOrigin',
    'securityOrigin',
    'url',
  ]) {
    const different = {
      ...doc,
      [field]:
        {
          type: 'page',
          documentURL: url,
          securityOrigin: '',
          contextOrigin: 'https://other.invalid',
          url: url + '#new',
        }[field] ?? 'replacement',
    };
    const mark = classes.length;
    assert.equal(guard.frame(different), false);
    assert.equal(classes.length, mark + 1, field);
  }
  assert.equal(guard.frame({ ...doc, securityOrigin: 'https://extra.invalid' }), true);
  assert.equal(guard.frame({ ...doc, contextOrigin: 'https://extra.invalid' }), true);
  assert.equal(protection([url]).frame(doc), true, 'cache is not shared across policies');
  for (const extra of [
    { url: 'about:blank', originRead: 'failed' },
    { unreachableURL: 'https://extra.invalid' },
    { unreachableUrl: 'https://extra.invalid' },
    { type: 'worker' },
    { sealed: true },
    { url: undefined },
    { loaderId: null },
    { url: url + 'x'.repeat(513) },
  ]) {
    const f = { ...doc, ...extra };
    const real = guard.frameClass(f).protected;
    const mark = classes.length;
    assert.equal(guard.frame(f), real);
    assert.equal(guard.frame(f), real);
    assert.equal(classes.length, mark + 2, JSON.stringify(extra));
  }
  for (let i = 0; i < 32; i++) guard.frame({ ...doc, loaderId: 'later-' + i });
  const mark = classes.length;
  assert.equal(guard.frame(doc), false);
  assert.equal(classes.length, mark + 1, 'old engine verdict was evicted');
  const client = 'snapshot-cache-client';
  const signIn = { ...doc, url: url + '?client_id=' + client };
  assert.equal(guard.frame(signIn), false);
  SIGN_IN_CLIENTS.add(client);
  t.after(() => SIGN_IN_CLIENTS.delete(client));
  const before = classes.length;
  assert.equal(guard.frame(signIn), true, 'a new sign-in client still protects the same URL');
  assert.equal(classes.length, before);
});

for (const edge of ['navigation', 'commit', 'context swap', 'seal', 'detach']) {
  test('snapshot classification rechecks identical facts after ' + edge, {
    timeout: 5000,
  }, async (t) => {
    const { classes, guardProtected } = await counted(t);
    const wire = protocol(t, guardProtected);
    const id = 'cache-document';
    const frame = { ...plainFrame(id), loaderId: 'cache-loader' };
    const page = wire.target(id, 'page', frame);
    const session = await wire.attach(id);
    const { is } = wire.inner();
    const f = { ...frame, url: frame.url + '#memo-probe' };
    const check = () => {
      assert.equal(is.frame(f), false);
      assert.equal(is.target({ ...f, type: 'page', targetId: id }), false);
    };
    const before = classes.length;
    check();
    check();
    assert.deepEqual(classes.slice(before), ['frame', 'target']);
    if (edge === 'seal') page.tree.frame = { ...errorFrame(id), loaderId: frame.loaderId };
    const [method, params] = {
      navigation: [
        'Page.frameStartedNavigating',
        { frameId: id, loaderId: 'pending', url: frame.url },
      ],
      commit: ['Page.frameNavigated', { frame }],
      'context swap': ['Runtime.executionContextsCleared', {}],
      seal: ['Page.frameNavigated', { frame: page.tree.frame }],
      detach: ['Target.detachedFromTarget', { sessionId: session, targetId: id }],
    }[edge];
    wire.emit({ method, params, ...(edge === 'detach' ? {} : { sessionId: 'guard-' + id }) });
    await flush();
    const after = classes.length;
    check();
    assert.deepEqual(classes.slice(after), ['frame', 'target']);
    if (edge === 'seal') {
      check();
      assert.deepEqual(classes.slice(after), ['frame', 'target', 'frame', 'target']);
      const mark = wire.sent.length;
      const answer = await wire.send('DOM.getDocument', {}, session);
      assert.match(answer.error?.message ?? '', /^slicc: refused:/);
      assert.equal(
        wire.clients(mark).some((m) => m.id === answer.id),
        false
      );
    }
  });
}
