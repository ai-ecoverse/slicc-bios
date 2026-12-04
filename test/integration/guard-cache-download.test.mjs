import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';
import { HEADERS, PROTECTED } from '../../src/seed/guard.js';
import { ordinary, plainFrame, protocol } from './guard-state-fixture.mjs';

const browserContextId = 'fixture-context';
const contexts = [{}, { browserContextId }];
const settings = ['allow', 'deny', 'default', 'allowAndName'].map((behavior) => ({
  behavior,
  ...(behavior.startsWith('allow') ? { downloadPath: '/fixture/downloads' } : {}),
}));
const methods = [
  ['Network.clearBrowserCache', [{}]],
  ['Page.setDownloadBehavior', settings.filter(({ behavior }) => behavior !== 'allowAndName')],
  ['Browser.setDownloadBehavior', settings.flatMap((p) => contexts.map((c) => ({ ...p, ...c })))],
  ['Browser.cancelDownload', contexts.map((c) => ({ guid: 'fixture-guid', ...c }))],
];

async function session(wire, route) {
  wire.hold((message) => {
    if (message.method !== 'Target.createBrowserContext') return false;
    queueMicrotask(() => wire.release(message, { result: { browserContextId } }));
    return true;
  });
  assert.deepEqual((await wire.send('Target.createBrowserContext')).result, { browserContextId });
  if (route === 'root') return undefined;
  wire.target('page').info.browserContextId = browserContextId;
  if (route !== 'page') {
    const child = wire.target(route, route, plainFrame(route, 'page'));
    Object.assign(child.info, { parentId: 'page', browserContextId });
  }
  return wire.attach(route);
}

async function row(wire, sessionId, method, params, refusal) {
  const mark = wire.sent.length;
  const answer = await wire.send(method, params, sessionId);
  const forwards = wire.sent.slice(mark).filter((message) => message.method === method);
  if (refusal) {
    assert.deepEqual(forwards, []);
    assert.deepEqual(wire.clients(mark), []);
    assert.deepEqual(answer.error, { code: -32000, message: refusal });
  } else {
    assert.deepEqual(forwards, [
      { id: answer.id, method, params, ...(sessionId && { sessionId }) },
    ]);
    assert.equal(answer.error, undefined);
  }
}

async function without(method) {
  const url = new URL('../../src/seed/guard.js', import.meta.url);
  url.searchParams.set('omit', method);
  const hook = registerHooks({
    load(specifier, context, next) {
      const loaded = next(specifier, context);
      if (specifier !== url.href) return loaded;
      return { ...loaded, source: `${loaded.source}\nUNSAFE.delete(${JSON.stringify(method)});` };
    },
  });
  try {
    return (await import(url.href)).guardProtected;
  } finally {
    hook.deregister();
  }
}

test('Playwright: default connect and new context', { timeout: 5000 }, async (t) => {
  const wire = protocol(t);
  const method = 'Browser.setDownloadBehavior';
  const options = { downloadPath: '/fixture/artifacts', eventsEnabled: true };
  await row(wire, undefined, method, { behavior: 'allowAndName', ...options }, PROTECTED);
  await session(wire, 'root');
  await row(wire, undefined, method, { behavior: 'deny', browserContextId, ...options }, PROTECTED);
});

for (const route of ['root', 'page', 'iframe', 'worker']) {
  for (const [method, shapes] of methods) {
    test(`${route}: ${method}`, { timeout: 5000 }, async (t) => {
      const wire = protocol(t);
      const sessionId = await session(wire, route);
      for (const params of shapes) await row(wire, sessionId, method, params, PROTECTED);
    });

    test(`${route}: ${method} control`, { timeout: 5000 }, async (t) => {
      const wire = protocol(t, await without(method));
      const sessionId = await session(wire, route);
      for (const params of shapes) await row(wire, sessionId, method, params);
    });
  }

  test(`${route}: download events`, { timeout: 5000 }, async (t) => {
    const wire = protocol(t);
    const sessionId = await session(wire, route);
    const mark = wire.delivered.length;
    for (const [method, params] of [
      [
        'Browser.downloadWillBegin',
        { guid: 'fixture', frameId: 'page', url: ordinary, suggestedFilename: 'fixture' },
      ],
      [
        'Browser.downloadProgress',
        { guid: 'fixture', totalBytes: 1, receivedBytes: 1, state: 'completed' },
      ],
    ])
      wire.emit({ method, sessionId, params });
    const fence = await wire.send('Browser.getVersion', {}, sessionId);
    assert.equal(fence.error, undefined);
    assert.deepEqual(wire.delivered.slice(mark), [fence]);
  });

  test(`${route}: scoped controls`, { timeout: 5000 }, async (t) => {
    const wire = protocol(t);
    const sessionId = await session(wire, route);
    await row(wire, sessionId, 'Network.setCacheDisabled', { cacheDisabled: true }, HEADERS);
    await row(wire, sessionId, 'Storage.clearDataForOrigin', {
      origin: new URL(ordinary).origin,
      storageTypes: 'local_storage',
    });
    if (route === 'root') await row(wire, sessionId, 'Storage.clearCookies', { browserContextId });
    else await row(wire, sessionId, 'Network.clearBrowserCookies', {});
  });
}
