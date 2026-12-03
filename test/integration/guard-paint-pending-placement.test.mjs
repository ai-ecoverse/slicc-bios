import assert from 'node:assert/strict';
import { test } from 'node:test';
import { flush, plainFrame, protocol } from './guard-ordering-fixture.mjs';
import { markerPixels } from './guard-paint-pixels.mjs';

const { guardProtected } = await import(process.env.GUARD_SOURCE ?? '../../src/seed/guard.js');
const image =
  'iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAIAAAD8GO2jAAAAJ0lEQVR4nO3NMQkAAAwDsPo33anoMQjkT5pORSAQCAQCgUAgEHwJDmDu+GrYQW2TAAAAAElFTkSuQmCC';

async function setup(t) {
  const wire = protocol(t, (raw, own) =>
    guardProtected(raw, own, new Map(), { kind: 'extension', version: '7.12.0' })
  );
  const id = 'paint-parent';
  const page = wire.target(id, 'page', { ...plainFrame(id), loaderId: 'original' });
  const session = await wire.attach(id);
  await wire.send('Page.enable', {}, session);
  const emitImage = (n) =>
    wire.emit({
      sessionId: session,
      method: 'Page.screencastFrame',
      params: { sessionId: n, data: image, metadata: { timestamp: n } },
    });
  const images = () =>
    wire.delivered
      .filter((m) => m.method === 'Page.screencastFrame')
      .map((m) => [m.params.sessionId, markerPixels(m.params.data)]);
  const release = () => {
    wire.hold(() => false);
    for (const message of [...wire.held]) wire.release(message);
  };
  t.after(release);
  const holdPlacement = async () => {
    const tree = (m) =>
      m.id >= 2 ** 30 && m.sessionId === 'guard-' + id && m.method === 'Page.getFrameTree';
    wire.hold(tree);
    page.tree.frame.loaderId = 'restored';
    wire.emit({
      sessionId: 'guard-' + id,
      method: 'Page.frameNavigated',
      params: { frame: page.tree.frame, type: 'BackForwardCacheRestore' },
    });
    await flush();
    assert.ok(
      wire.held.some(tree),
      'the guardian is waiting for the restored document’s frame tree'
    );
    return { placed: wire.inner().placing.get(id) };
  };
  return { wire, session, page, id, emitImage, images, release, holdPlacement };
}

test('extension cast locks pixels from receipt of a restore until nested placement completes', {
  timeout: 5000,
}, async (t) => {
  const { wire, session, page, id, emitImage, images, release, holdPlacement } = await setup(t);
  const start = () => wire.send('Page.startScreencast', { format: 'png' }, session);
  assert.equal((await start()).error, undefined);
  emitImage(1);
  await flush();
  assert.deepEqual(images(), [[1, 1024]], 'ordinary pixels reach the active cast');
  const mark = wire.sent.length;
  const middle = plainFrame('middle', id);
  page.tree.childFrames = [
    {
      frame: middle,
      childFrames: [
        {
          frame: {
            ...plainFrame('leaf', middle.id),
            url: 'https://protected.invalid/child',
            securityOrigin: 'https://protected.invalid',
            loaderId: 'protected-loader',
          },
        },
      ],
    },
  ];
  const { placed } = await holdPlacement();
  emitImage(2);
  await flush();
  assert.deepEqual(
    images(),
    [[1, 1024]],
    'a marked frame must not reach the client while placement is pending'
  );
  assert.ok(
    wire.sent
      .slice(mark)
      .some((m) => m.id >= 2 ** 30 && m.sessionId === session && m.method === 'Page.stopScreencast')
  );
  release();
  await placed;
  emitImage(3);
  await flush();
  assert.deepEqual(images(), [[1, 1024]]);
  assert.match((await start()).error?.message ?? '', /^slicc: refused:/);
});

test('extension does not publish a pending screenshot across re-placement of an ordinary root', {
  timeout: 5000,
}, async (t) => {
  const { wire, session, release, holdPlacement } = await setup(t);
  wire.target('other', 'page', { ...plainFrame('other'), loaderId: 'other-loader' });
  const other = await wire.attach('other');
  const capture = (m) => m.id < 2 ** 30 && m.method === 'Page.captureScreenshot';
  wire.hold(capture);
  const first = wire.request('Page.captureScreenshot', { format: 'png' }, session);
  await flush();
  const sent = wire.held.find(capture);
  assert.ok(sent, 'screenshot reached the browser on the placed ordinary page');
  const { placed } = await holdPlacement();
  wire.release(sent, { result: { data: image } });
  const answer = await first.answer;
  assert.match(answer.error?.message ?? '', /^slicc: refused:/);
  assert.equal(answer.result, undefined);
  assert.equal(
    (await wire.send('Page.captureScreenshot', { format: 'png' }, other)).error,
    undefined,
    'unrelated ordinary target remains paintable during placement'
  );
  release();
  await placed;
  assert.equal(
    (await wire.send('Page.captureScreenshot', { format: 'png' }, session)).error,
    undefined,
    'a new capture works after ordinary placement'
  );
});
