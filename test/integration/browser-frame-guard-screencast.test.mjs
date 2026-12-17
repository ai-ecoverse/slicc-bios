import assert from 'node:assert/strict';
import test from 'node:test';
import { SAMPLE_GAP } from '../../src/seed/browser.js';
import { counts, flush, framesOf, PROTECTED } from './browser-frame-guard-fixture.mjs';
import { iconSnapshot, sharedIconBrowser } from './fixtures/shared-dom-icon.mjs';

for (const url of PROTECTED) {
  test(`a flowing screencast pauses without ack when the live URL turns ${url}`, async (t) => {
    const { browser, calls, client, setURL, emit } = sharedIconBrowser(t);
    const frames = framesOf(browser);
    await client().attach();
    browser.port.watch('tab', { width: 100, height: 100 });
    await flush(t, 0);
    const cast = calls.find((call) => call.method === 'Page.startScreencast');
    assert.ok(cast, 'watch must start a screencast on the held session');
    const acksBefore = calls.filter((call) => call.method === 'Page.screencastFrameAck').length;
    emit({
      method: 'Page.screencastFrame',
      sessionId: cast.session,
      params: { data: 'ordinary-frame', sessionId: 1 },
    });
    await flush(t, 0);
    await flush(t, 500);
    assert.equal(frames.length, 1);
    assert.ok(
      calls.filter((call) => call.method === 'Page.screencastFrameAck').length > acksBefore
    );
    const stopsBefore = calls.filter((call) => call.method === 'Page.stopScreencast').length;
    const infosBefore = counts(calls).info;
    setURL(url, 'VAULT-MARK');
    emit({
      method: 'Page.screencastFrame',
      sessionId: cast.session,
      params: { data: 'protected-frame', sessionId: 2 },
    });
    await flush(t, 0);
    await flush(t, 500);
    assert.equal(frames.length, 1);
    assert.ok(counts(calls).info > infosBefore);
    assert.ok(calls.filter((call) => call.method === 'Page.stopScreencast').length > stopsBefore);
    const acksAfter = calls.filter((call) => call.method === 'Page.screencastFrameAck');
    assert.ok(
      !acksAfter.some((call) => call.params?.sessionId === 2),
      'the protected frame must not be acked'
    );
    await assert.rejects(() => browser.port.screenshot('tab'), /not a tab SLICC is using/);
  });
}

test('a flowing screencast resumes after a protected URL returns to ordinary', async (t) => {
  const { browser, calls, client, setURL, emit } = sharedIconBrowser(t);
  const frames = framesOf(browser);
  await client().attach();
  browser.port.watch('tab', { width: 100, height: 100 });
  await flush(t, 0);
  const cast = calls.find((call) => call.method === 'Page.startScreencast');
  emit({
    method: 'Page.screencastFrame',
    sessionId: cast.session,
    params: { data: 'ordinary-frame', sessionId: 1 },
  });
  await flush(t, 0);
  await flush(t, 500);
  assert.equal(frames.length, 1);
  setURL('https://protected.invalid/secret', 'VAULT-MARK');
  emit({
    method: 'Page.screencastFrame',
    sessionId: cast.session,
    params: { data: 'protected-frame', sessionId: 2 },
  });
  await flush(t, 0);
  await flush(t, 500);
  assert.equal(frames.length, 1);
  assert.ok(
    !calls.some((call) => call.method === 'Page.screencastFrameAck' && call.params?.sessionId === 2)
  );
  setURL('https://ordinary.invalid/page', 'ordinary');
  const startsBefore = calls.filter((call) => call.method === 'Page.startScreencast').length;
  await flush(t, SAMPLE_GAP);
  await flush(t, 0);
  assert.ok(
    calls.filter((call) => call.method === 'Page.startScreencast').length > startsBefore,
    'a passing sample must restart the screencast'
  );
  const resumed = [...calls].reverse().find((call) => call.method === 'Page.startScreencast');
  emit({
    method: 'Page.screencastFrame',
    sessionId: resumed.session,
    params: { data: 'resumed-frame', sessionId: 3 },
  });
  await flush(t, 0);
  await flush(t, 500);
  assert.ok(frames.some((frame) => frame.src.includes('resumed-frame')));
  assert.ok(
    calls.some((call) => call.method === 'Page.screencastFrameAck' && call.params?.sessionId === 3)
  );
});

test('a probe failure during a screencast pauses it without acking the frame', async (t) => {
  let probes = 0;
  const { browser, calls, client, emit } = sharedIconBrowser(t, iconSnapshot(), {
    getTargetInfo: ({ params, url, title }) => {
      probes += 1;
      if (probes > 1) throw new Error('Target.getTargetInfo failed');
      return {
        targetInfo: { targetId: params.targetId ?? 'tab', type: 'page', title, url },
      };
    },
  });
  const frames = framesOf(browser);
  await client().attach();
  browser.port.watch('tab', { width: 100, height: 100 });
  await flush(t, 0);
  const cast = calls.find((call) => call.method === 'Page.startScreencast');
  emit({
    method: 'Page.screencastFrame',
    sessionId: cast.session,
    params: { data: 'ordinary-frame', sessionId: 1 },
  });
  await flush(t, 0);
  await flush(t, 500);
  assert.equal(frames.length, 1);
  const stopsBefore = calls.filter((call) => call.method === 'Page.stopScreencast').length;
  emit({
    method: 'Page.screencastFrame',
    sessionId: cast.session,
    params: { data: 'failed-probe-frame', sessionId: 2 },
  });
  await flush(t, 0);
  await flush(t, 500);
  assert.equal(frames.length, 1);
  assert.ok(calls.filter((call) => call.method === 'Page.stopScreencast').length > stopsBefore);
  assert.ok(
    !calls.some((call) => call.method === 'Page.screencastFrameAck' && call.params?.sessionId === 2)
  );
});

test('a screencast resumes after a failing-first probe then a passing sample', async (t) => {
  let failOnce = true;
  const { browser, calls, client, emit } = sharedIconBrowser(t, iconSnapshot(), {
    getTargetInfo: ({ params, url, title }) => {
      if (failOnce) {
        failOnce = false;
        throw new Error('Target.getTargetInfo failed');
      }
      return {
        targetInfo: { targetId: params.targetId ?? 'tab', type: 'page', title, url },
      };
    },
  });
  const frames = framesOf(browser);
  await client().attach();
  browser.port.watch('tab', { width: 100, height: 100 });
  await flush(t, 0);
  const cast = calls.find((call) => call.method === 'Page.startScreencast');
  emit({
    method: 'Page.screencastFrame',
    sessionId: cast.session,
    params: { data: 'failed-first-frame', sessionId: 1 },
  });
  await flush(t, 0);
  await flush(t, 500);
  assert.equal(frames.length, 0);
  assert.ok(
    !calls.some((call) => call.method === 'Page.screencastFrameAck' && call.params?.sessionId === 1)
  );
  assert.ok(calls.some((call) => call.method === 'Page.stopScreencast'));
  const startsBefore = calls.filter((call) => call.method === 'Page.startScreencast').length;
  await flush(t, SAMPLE_GAP);
  await flush(t, 0);
  assert.ok(
    calls.filter((call) => call.method === 'Page.startScreencast').length > startsBefore,
    'a passing sample must restart the screencast'
  );
  const resumed = [...calls].reverse().find((call) => call.method === 'Page.startScreencast');
  emit({
    method: 'Page.screencastFrame',
    sessionId: resumed.session,
    params: { data: 'after-resume-frame', sessionId: 2 },
  });
  await flush(t, 0);
  await flush(t, 500);
  assert.ok(frames.some((frame) => frame.src.includes('after-resume-frame')));
  assert.ok(
    calls.some((call) => call.method === 'Page.screencastFrameAck' && call.params?.sessionId === 2)
  );
});
