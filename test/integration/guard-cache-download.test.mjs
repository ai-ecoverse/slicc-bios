import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';
import { HEADERS, PROTECTED } from '../../src/seed/guard.js';
import { ordinary, plainFrame, protocol } from './guard-state-fixture.mjs';

const browserContextId = 'fixture-context';
const methods = [
  ['Network.clearBrowserCache', [{}]],
  [
    'Browser.cancelDownload',
    [{ guid: 'fixture-download' }, { guid: 'fixture-download', browserContextId }],
  ],
  [
    'Page.setDownloadBehavior',
    [
      { behavior: 'allow', downloadPath: '/fixture/downloads' },
      { behavior: 'deny' },
      { behavior: 'default' },
    ],
  ],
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
      const rules = method === 'Browser.cancelDownload' ? 'UNSAFE' : 'NEVER_FORWARD';
      return { ...loaded, source: `${loaded.source}\n${rules}.delete(${JSON.stringify(method)});` };
    },
  });
  try {
    return (await import(url.href)).guardProtected;
  } finally {
    hook.deregister();
  }
}

test('root: ordinary download', { timeout: 5000 }, async (t) => {
  const wire = protocol(t);
  await session(wire, 'page');
  await row(wire, undefined, 'Browser.setDownloadBehavior', {
    behavior: 'allowAndName',
    browserContextId,
    downloadPath: '/fixture/downloads',
    eventsEnabled: true,
  });
  const guid = 'fixture-download';
  const events = [
    {
      method: 'Browser.downloadWillBegin',
      params: { guid, frameId: 'page', url: ordinary, suggestedFilename: 'fixture' },
    },
    {
      method: 'Browser.downloadProgress',
      params: { guid, state: 'inProgress', receivedBytes: 1, totalBytes: 2 },
    },
  ];
  const mark = wire.delivered.length;
  for (const event of events) wire.emit(event);
  await row(wire, undefined, 'Browser.cancelDownload', { guid, browserContextId });
  assert.deepEqual(
    wire.delivered.slice(mark).filter((message) => message.method),
    events
  );
});

for (const route of ['root', 'page', 'iframe', 'worker']) {
  for (const [method, shapes] of methods) {
    const refusal = route === 'root' && method === 'Browser.cancelDownload' ? undefined : PROTECTED;
    test(`${route}: ${method}`, { timeout: 5000 }, async (t) => {
      const wire = protocol(t);
      const sessionId = await session(wire, route);
      for (const params of shapes) await row(wire, sessionId, method, params, refusal);
    });

    if (!refusal) continue;
    test(`${route}: ${method} control`, { timeout: 5000 }, async (t) => {
      const wire = protocol(t, await without(method));
      const sessionId = await session(wire, route);
      for (const params of shapes) await row(wire, sessionId, method, params);
    });
  }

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
