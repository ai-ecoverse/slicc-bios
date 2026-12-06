import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { test } from 'node:test';
import { removalWorkflow } from './stock-removal.mjs';
import { removalResult, removalTraffic } from './stock-removal-client.mjs';
import { RemovalDeadline, removalProgress } from './stock-removal-progress.mjs';

const url = 'https://parent.invalid/fixture',
  inner = 'https://child.invalid/fixture';
const image = Buffer.alloc(128);
image.set([137, 80, 78, 71, 13, 10, 26, 10]);
const refusal = 'slicc: refused: fixture capture';
class ClientTimeout extends Error {}

async function outcome({
  mode = 'png',
  notify = false,
  stale = true,
  physical = true,
  changeLoader = false,
} = {}) {
  const traffic = removalTraffic(url),
    progress = removalProgress((e) => e instanceof ClientTimeout);
  const page = new EventEmitter(),
    root = {},
    frame = { url: () => inner, parentFrame: () => root, $eval: () => true };
  let clicked = false,
    calls = 0,
    error,
    deadlineFired = false;
  const packet = (m, out = false) => traffic.packet(1, { sessionId: 'parent', ...m }, out);
  const commit = (loaderId) =>
    packet({ method: 'Page.frameNavigated', params: { frame: { id: 'root', loaderId, url } } });
  page.goto = () => {
    packet({ id: 1, method: 'Page.navigate', params: { url } }, true);
    packet({ id: 1, result: { frameId: 'root', loaderId: 'same' } });
    commit('same');
    page.emit('framenavigated', frame);
  };
  page.mainFrame = () => root;
  page.$ = () => ({ contentFrame: () => frame, dispose() {} });
  page.$eval = (_selector, _callback, nonce) =>
    nonce === undefined ? 'original' : clicked && physical && nonce === 'original';
  page.frames = () => (clicked && !stale ? [root] : [root, frame]);
  page.click = () => {
    clicked = true;
    if (changeLoader) commit('different');
    page.emit('framedetached', notify ? frame : {});
  };
  page.screenshot = async () => {
    const id = clicked ? 3 : 2;
    if (clicked) {
      assert.equal(++calls, 1, 'only one post API call');
      if (mode === 'preparation') throw new Error('slicc: refused: ordinary preparation');
      if (mode === 'deadline') return new Promise(() => {});
      if (mode === 'gap') {
        traffic.lost(1);
        throw new Error('client disconnected');
      }
    }
    packet({ id, method: 'Page.captureScreenshot' }, true);
    if (clicked && mode === 'client timeout') throw new ClientTimeout();
    if (clicked && ['refused', 'mismatch', 'other'].includes(mode)) {
      const reason = mode === 'other' ? 'other fixture error' : refusal;
      packet({ id, error: { code: -32000, message: reason } });
      throw new Error(
        'Page.captureScreenshot: ' + (mode === 'mismatch' ? refusal + ' elsewhere' : reason)
      );
    }
    packet({ id, result: { data: image.toString('base64') } });
    return image;
  };
  const run = (name, work) =>
    progress.at(name, async () => {
      const abort = new AbortController();
      let timer;
      try {
        return await Promise.race([
          work(abort.signal),
          new Promise((_, reject) => {
            timer = setTimeout(() => {
              deadlineFired = true;
              reject(new RemovalDeadline('no fixture reply for ' + name));
            }, 250);
          }),
        ]);
      } finally {
        clearTimeout(timer);
        abort.abort();
      }
    });
  try {
    await removalWorkflow(page, run, url, inner, traffic, progress);
  } catch (e) {
    progress.fail(e);
    error = e;
  }
  traffic.end();
  assert.equal(page.listenerCount('framedetached'), 0);
  assert.equal(page.listenerCount('framenavigated'), 0);
  const pub = traffic.summary(),
    result = {
      ...removalResult(error ? 'failed' : 'returned', pub, null),
      ...progress.report(pub),
    };
  assert.equal(result.postNativeCalls, null, 'no private observer was supplied');
  return { result, calls, error, deadlineFired };
}

test('a verified fixture removal attempts capture and preserves its refusal without the public detach', async () => {
  const { result: r, calls, error, deadlineFired } = await outcome({ mode: 'refused' });
  assert.ok(error, 'the ordinary workflow failed');
  assert.equal(deadlineFired, false);
  assert.equal(calls, 1);
  assert.deepEqual(
    [r.physicalRemoval, r.detachAtPostCall, r.detachObserved, r.listedAtPostCall, r.listedAtExit],
    [true, false, false, true, true]
  );
  assert.deepEqual(
    [r.postApiCalled, r.matchingPublicCapture, r.publicPostReply, r.postCaptureOutcome],
    [true, 'observed', 'standard refusal', 'standard capture refusal and client rejection']
  );
  assert.deepEqual(r.firstFailure, { stage: 'after removal screenshot', kind: 'error' });
  assert.equal(r.returnedPostPng, null);
});

test('a returned image does not erase stale client frame state', async () => {
  const { result: r, calls, error } = await outcome();
  assert.ok(error);
  assert.equal(calls, 1);
  assert.equal(r.postCaptureOutcome, 'returned matching PNG');
  assert.equal(r.matchedPostPng, true);
  assert.equal(r.listedAtExit, true);
  assert.equal(r.firstFailure.stage, 'check client frame detachment');
});

test('an observed exact detach and matched post-removal image preserve the ordinary positive', async () => {
  const { result: r, calls, error } = await outcome({ notify: true, stale: false });
  assert.equal(error, undefined);
  assert.equal(calls, 1);
  assert.equal(r.returnedPostPng, true);
  assert.equal(r.matchedPostPng, true);
  assert.equal(r.detachObserved, true);
  assert.equal(r.listedAtExit, false);
  assert.equal(r.firstFailure, null);
});

for (const [name, facts] of [
  ['absent physical marker', { physical: false }],
  ['changed parent loader', { changeLoader: true }],
])
  test('no post API call with ' + name, async () => {
    const { result: r, calls, error, deadlineFired } = await outcome(facts);
    assert.ok(error);
    assert.equal(deadlineFired, false);
    assert.equal(calls, 0);
    assert.deepEqual(
      [r.physicalRemoval, r.postApiCalled, r.postCaptureOutcome, r.matchingPublicCapture],
      [false, false, 'not reached', 'not attempted']
    );
    assert.equal(r.firstFailure.stage, 'confirm fixture removal');
  });

for (const [mode, status, receipt] of [
  [
    'preparation',
    'client failed before a matching public capture request was observed',
    'not observed',
  ],
  ['other', 'other capture error', 'observed'],
  ['mismatch', 'client rejection not matched to public refusal', 'observed'],
  ['deadline', 'fixture deadline', 'not observed'],
  ['client timeout', 'client timeout', 'observed'],
  ['gap', 'unknown', 'unmeasured'],
])
  test('post-removal ' + mode + ' is not a matched capture refusal', async () => {
    const { result: r, calls, error, deadlineFired } = await outcome({ mode });
    assert.ok(error);
    assert.equal(calls, 1);
    assert.equal(r.physicalRemoval, true);
    assert.equal(r.postApiCalled, true);
    assert.equal(deadlineFired, mode === 'deadline');
    assert.equal(r.firstFailure.stage, 'after removal screenshot');
    assert.equal(r.matchingPublicCapture, receipt);
    assert.equal(r.postCaptureOutcome, status);
    assert.equal(r.matchedPostPng, false);
  });
