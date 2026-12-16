import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import { test } from 'node:test';
import { guardHost, OLDER_FAKE, targets } from './guard-set.mjs';
import { CURRENT_EXTENSION } from './real-extension.mjs';

const REFUSED = /^slicc: refused:/;
async function closedPort() {
  const server = createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  await new Promise((resolve) => server.close(resolve));
  return port;
}

const outcome = async (promise) => {
  try {
    return { ok: true, result: await promise };
  } catch (error) {
    return { ok: false, error: String(error?.message ?? error) };
  }
};
const verdict = (answer) =>
  answer.ok ? 'answered' : REFUSED.test(answer.error) ? 'refused' : `error: ${answer.error}`;

async function until(check, ms) {
  const end = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value || Date.now() >= end) return value;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
}

async function measure(client, session) {
  return {
    dom: verdict(await outcome(client.send('DOM.getDocument', { depth: 1 }, session))),
    shot: verdict(await outcome(client.send('Page.captureScreenshot', { format: 'png' }, session))),
    input: verdict(
      await outcome(
        client.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 10, y: 10 }, session)
      )
    ),
    runtime: verdict(
      await outcome(
        client.send(
          'Runtime.evaluate',
          { expression: 'document.title', returnByValue: true },
          session
        )
      )
    ),
  };
}

async function framedError(t, extension, path = '/') {
  const clientFactory = await guardHost(t, 'extension', { extension });
  framedError.inspect = clientFactory.inspect;
  const { client, unguarded, close } = await clientFactory('extension')({});
  t.after(() => close());
  const tag = `error-frame-${Date.now()}`;
  const FAILED = `${new URL(targets.ordinary).protocol}//${new URL(targets.ordinary).hostname}:${await closedPort()}${path}`;
  const url = `${targets.ordinary}/framed?tag=${tag}&url=${encodeURIComponent(FAILED)}&log=${encodeURIComponent(targets.log)}`;
  const { targetId } = await unguarded.send('Target.createTarget', { url });
  t.after(() => outcome(unguarded.send('Target.closeTarget', { targetId })));
  const { sessionId: raw } = await unguarded.send('Target.attachToTarget', {
    targetId,
    flatten: true,
  });
  const walk = (node) => [node.frame, ...(node.childFrames ?? []).flatMap(walk)];
  const errorFrame = async () => {
    const { frameTree } = await unguarded.send('Page.getFrameTree', {}, raw);
    const local = walk(frameTree)
      .slice(1)
      .some((frame) => frame.unreachableUrl || frame.url.startsWith('chrome-error:'));
    const { targetInfos } = await unguarded.send('Target.getTargets');
    const remote = targetInfos.some(
      (info) =>
        info.type === 'iframe' &&
        info.parentId === targetId &&
        (info.url.startsWith('chrome-error:') || info.url === FAILED)
    );
    return local || remote;
  };
  assert.ok(await until(errorFrame, 15000), 'the iframe failed to load without the guard');
  const attached = await client.send('Target.attachToTarget', { targetId, flatten: true });
  const session = attached.sessionId;
  await outcome(client.send('Page.enable', {}, session));
  return { client, unguarded, raw, session, errorFrame };
}


function facts() {
  const g = window.frameInner;
  if (!g) return { guard: false };
  const pages = [...g.scopes].filter(([id]) => g.targets.get(id)?.type === 'page');
  return pages.map(([id, scope]) => ({
    remoteBackendOwners: scope.remoteBackendOwners?.size ?? -1,
    remoteOwners: scope.remoteOwners?.size ?? -1,
    owners: scope.owners?.size ?? -1,
    treeFrames: scope.treeFrames?.size ?? -1,
    frames: scope.frames?.size ?? -1,
    ownersReady: scope.ownersReady,
    ready: scope.ready,
    privateUnproven: Boolean(scope.privateUnproven),
    privateProtected: Boolean(scope.privateProtected),
    privatePlaced: Boolean(scope.privatePlaced),
    placement: scope.privatePlacement?.outcome ?? 'none',
    childScopes: [...g.scopes].filter(([, s]) => s.parent === id).length,
    errorFrames: [...g.relatedFrames(scope.frames)].filter((f) => g.errorFrames.has(f)).length,
    contentErrors: [...g.relatedFrames(scope.frames)].filter((f) => g.contentErrors.has(f)).length,
    locked: g.pageLocked(id),
    extensionFrames: g.extensionFrames === true,
    reader: typeof g.privateFrames === 'function',
  }));
}

test(`diag fake ${OLDER_FAKE}: error iframe placement facts`, { timeout: 10 * 60 * 1000 }, async (t) => {
  const { client, session } = await framedError(t, OLDER_FAKE);
  const before = await framedError.inspect(facts);
  const present = await measure(client, session);
  const after = await framedError.inspect(facts);
  console.log(`FRAME-OLD-DIAG ${JSON.stringify({ before, present, after })}`);
});
