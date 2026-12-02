import assert from 'node:assert/strict';
import test from 'node:test';
import { BIG, SAMPLE_GAP, SHOT_GAP } from '../../src/seed/browser.js';
import { iconSnapshot, sharedIconBrowser } from './fixtures/shared-dom-icon.mjs';

const icon = 'data:image/svg+xml,%3Csvg/%3E';
const PROTECTED = [
  'https://protected.invalid/secret',
  'https://seven.sliccy.ai/',
  'https://signin.invalid/authorize?client_id=experience-catalyst-prod',
];

async function flush(t, ms = 0) {
  t.mock.timers.tick(ms);
  await new Promise((resolve) => setImmediate(resolve));
}

function framesOf(browser) {
  const seen = [];
  browser.port.on('frame', (frame) => seen.push(frame));
  return seen;
}

function counts(calls) {
  const of = (method) => calls.filter((call) => call.method === method).length;
  return {
    info: of('Target.getTargetInfo'),
    shot: of('Page.captureScreenshot'),
    snap: of('DOMSnapshot.captureSnapshot'),
    metrics: of('Page.getLayoutMetrics'),
  };
}

async function finish(connection, kind, url) {
  connection.send(
    JSON.stringify({
      method: 'Slicc.action',
      params: {
        phase: 'start',
        kind,
        url,
        tab: 'tab',
        agent: 'cone:agent-1',
      },
    })
  );
  connection.send(
    JSON.stringify({
      method: 'Slicc.action',
      params: { phase: 'end', ok: true, tab: 'tab' },
    })
  );
}

for (const url of PROTECTED) {
  for (const kind of ['reload', 'goto', 'open']) {
    test(`a finished ${kind} of ${url} captures nothing`, async (t) => {
      const snapshot = iconSnapshot({
        url,
        links: [{ attributes: { rel: 'icon', href: icon } }],
      });
      const { browser, calls, client, setURL } = sharedIconBrowser(t, snapshot, { tabURL: url });
      const frames = framesOf(browser);
      const { connection, attach } = client();
      await attach();
      setURL(url);
      await finish(connection, kind, url);
      await flush(t, 0);
      await flush(t, SHOT_GAP);
      const tallied = counts(calls);
      assert.equal(tallied.shot, 0, JSON.stringify(calls.map((c) => c.method)));
      assert.equal(tallied.snap, 0);
      assert.equal(tallied.metrics, 0);
      assert.equal(frames.length, 0);
      await assert.rejects(() => browser.port.screenshot('tab'), /not a tab SLICC is using/);
      assert.equal((await browser.port.list())[0]?.favicon, undefined);
    });
  }
}

test('a finished goto whose infos are still ordinary but the live URL is protected captures nothing', async (t) => {
  const protectedURL = 'https://protected.invalid/secret';
  const snapshot = iconSnapshot({
    url: protectedURL,
    links: [{ attributes: { rel: 'icon', href: icon } }],
  });
  const { browser, calls, client, setURL } = sharedIconBrowser(t, snapshot);
  const frames = framesOf(browser);
  const { connection, call, attach } = client();
  await attach();
  await call('Target.getTargets');
  setURL(protectedURL);
  await finish(connection, 'goto', protectedURL);
  await flush(t, 0);
  await flush(t, SHOT_GAP);
  const tallied = counts(calls);
  assert.equal(tallied.shot, 0);
  assert.equal(tallied.snap, 0);
  assert.equal(frames.length, 0);
  assert.equal((await browser.port.list())[0]?.favicon, undefined);
});

test('navigate to a protected URL settles without a snapshot or screenshot', async (t) => {
  const protectedURL = 'https://protected.invalid/secret';
  const { browser, calls, client, setURL } = sharedIconBrowser(t);
  const frames = framesOf(browser);
  await client().attach();
  setURL(protectedURL);
  browser.port.navigate('tab', protectedURL);
  await flush(t, 0);
  await flush(t, SHOT_GAP);
  const tallied = counts(calls);
  assert.equal(tallied.shot, 0);
  assert.equal(tallied.snap, 0);
  assert.equal(frames.length, 0);
});

test('a session end on a protected tab settles without a snapshot or screenshot', async (t) => {
  const protectedURL = 'https://protected.invalid/secret';
  const { browser, calls, client, setURL } = sharedIconBrowser(t, iconSnapshot(), {
    tabURL: protectedURL,
  });
  const frames = framesOf(browser);
  const { call, attach } = client();
  const attached = await attach();
  setURL(protectedURL);
  await call('Target.detachFromTarget', { sessionId: attached.sessionId });
  await flush(t, 0);
  await flush(t, SHOT_GAP);
  const tallied = counts(calls);
  assert.equal(tallied.shot, 0);
  assert.equal(tallied.snap, 0);
  assert.equal(frames.length, 0);
});

test('a URL that turns protected between the probe and the re-check discards the shot', async (t) => {
  const protectedURL = 'https://protected.invalid/secret';
  let probes = 0;
  const { browser, calls, client } = sharedIconBrowser(t, iconSnapshot(), {
    getTargetInfo: ({ url, title, params }) => {
      probes += 1;
      return {
        targetInfo: {
          targetId: params.targetId ?? 'tab',
          type: 'page',
          title,
          url: probes === 1 ? url : protectedURL,
        },
      };
    },
  });
  const frames = framesOf(browser);
  await client().attach();
  await assert.rejects(() => browser.port.screenshot('tab'), /not a tab SLICC is using/);
  assert.equal(counts(calls).shot, 1);
  assert.equal(frames.length, 0);
  await assert.rejects(() => browser.port.screenshot('tab'), /not a tab SLICC is using/);
});

test('screenshot does not return a cached frame after the tab turns protected', async (t) => {
  const protectedURL = 'https://protected.invalid/secret';
  const { browser, calls, client, setURL } = sharedIconBrowser(t);
  const frames = framesOf(browser);
  await client().attach();
  const src = await browser.port.screenshot('tab');
  assert.match(src, /^data:image\/jpeg/);
  assert.equal(frames.length, 1);
  const afterShot = counts(calls);
  setURL(protectedURL);
  await assert.rejects(() => browser.port.screenshot('tab'), /not a tab SLICC is using/);
  assert.equal(counts(calls).shot, afterShot.shot);
  await assert.rejects(() => browser.port.screenshot('tab'), /not a tab SLICC is using/);
});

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

for (const url of PROTECTED) {
  test(`resume drops an in-flight check that started before pause for ${url}`, async (t) => {
    let probes = 0;
    let gate;
    const { browser, calls, client, setURL, emit } = sharedIconBrowser(t, iconSnapshot(), {
      getTargetInfo: ({ params, url: live, title }) => {
        probes += 1;
        if (probes === 2) {
          gate = Promise.withResolvers();
          return gate.promise.then(() => ({
            targetInfo: {
              targetId: params.targetId ?? 'tab',
              type: 'page',
              title: 'ordinary',
              url: 'https://ordinary.invalid/page',
            },
          }));
        }
        return {
          targetInfo: { targetId: params.targetId ?? 'tab', type: 'page', title, url: live },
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
    emit({
      method: 'Page.screencastFrame',
      sessionId: cast.session,
      params: { data: 'IN-FLIGHT-PIXELS', sessionId: 7 },
    });
    await flush(t, 0);
    assert.ok(gate);
    setURL(url, 'VAULT-MARK');
    emit({
      method: 'Page.screencastFrame',
      sessionId: cast.session,
      params: { data: 'protected-frame', sessionId: 8 },
    });
    await flush(t, 0);
    await flush(t, 500);
    assert.ok(!frames.some((frame) => frame.src.includes('IN-FLIGHT-PIXELS')));
    setURL('https://ordinary.invalid/page', 'ordinary');
    const startsBefore = calls.filter((call) => call.method === 'Page.startScreencast').length;
    await flush(t, SAMPLE_GAP);
    await flush(t, 0);
    assert.ok(calls.filter((call) => call.method === 'Page.startScreencast').length > startsBefore);
    gate.resolve();
    await flush(t, 0);
    await flush(t, 500);
    assert.ok(!frames.some((frame) => frame.src.includes('IN-FLIGHT-PIXELS')));
    assert.ok(
      !calls.some(
        (call) => call.method === 'Page.screencastFrameAck' && call.params?.sessionId === 7
      )
    );
    const shot = await browser.port.screenshot('tab');
    assert.ok(!String(shot).includes('IN-FLIGHT-PIXELS'));
  });

  test(`resume drops an old-cast frame delivered during startScreencast after ${url}`, async (t) => {
    let starts = 0;
    const { browser, calls, client, setURL, emit } = sharedIconBrowser(t, iconSnapshot(), {
      onStartScreencast: ({ session, emit: castEmit }) => {
        starts += 1;
        if (starts < 2) return;
        castEmit({
          method: 'Page.screencastFrame',
          sessionId: session,
          params: { data: 'OLD-CAST-PIXELS', sessionId: 77 },
        });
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
    setURL(url, 'VAULT-MARK');
    emit({
      method: 'Page.screencastFrame',
      sessionId: cast.session,
      params: { data: 'protected-frame', sessionId: 2 },
    });
    await flush(t, 0);
    await flush(t, 500);
    setURL('https://ordinary.invalid/page', 'ordinary');
    await flush(t, SAMPLE_GAP);
    await flush(t, 0);
    await flush(t, 500);
    assert.ok(starts >= 2);
    assert.ok(!frames.some((frame) => frame.src.includes('OLD-CAST-PIXELS')));
    assert.ok(
      !calls.some(
        (call) => call.method === 'Page.screencastFrameAck' && call.params?.sessionId === 77
      )
    );
    const shot = await browser.port.screenshot('tab');
    assert.ok(!String(shot).includes('OLD-CAST-PIXELS'));
  });
}

test('a quality restart drops an in-flight check that started before adapt', async (t) => {
  let probes = 0;
  let gate;
  const { browser, calls, client, emit } = sharedIconBrowser(t, iconSnapshot(), {
    getTargetInfo: ({ params, url: live, title }) => {
      probes += 1;
      if (probes === 2) {
        gate = Promise.withResolvers();
        return gate.promise.then(() => ({
          targetInfo: {
            targetId: params.targetId ?? 'tab',
            type: 'page',
            title: 'ordinary',
            url: 'https://ordinary.invalid/page',
          },
        }));
      }
      return {
        targetInfo: { targetId: params.targetId ?? 'tab', type: 'page', title, url: live },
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
  emit({
    method: 'Page.screencastFrame',
    sessionId: cast.session,
    params: { data: 'RESTART-STALE-PIXELS', sessionId: 41 },
  });
  await flush(t, 0);
  assert.ok(gate);
  const big = 'x'.repeat(Math.ceil((BIG + 1) / 0.75) + 8);
  const startsBefore = calls.filter((call) => call.method === 'Page.startScreencast').length;
  emit({
    method: 'Page.screencastFrame',
    sessionId: cast.session,
    params: { data: big, sessionId: 42 },
  });
  await flush(t, 0);
  await flush(t, 500);
  assert.ok(calls.filter((call) => call.method === 'Page.startScreencast').length > startsBefore);
  gate.resolve();
  await flush(t, 0);
  await flush(t, 500);
  assert.ok(!frames.some((frame) => frame.src.includes('RESTART-STALE-PIXELS')));
  assert.ok(
    !calls.some(
      (call) => call.method === 'Page.screencastFrameAck' && call.params?.sessionId === 41
    )
  );
  const shot = await browser.port.screenshot('tab');
  assert.ok(!String(shot).includes('RESTART-STALE-PIXELS'));
});

test('an old-cast frame after a later pause stop resolves is dropped', async (t) => {
  const stops = [];
  const { browser, calls, client, setURL, emit } = sharedIconBrowser(t, iconSnapshot(), {
    onStopScreencast: () => {
      const gate = Promise.withResolvers();
      stops.push(gate);
      return gate.promise;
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
  setURL('https://protected.invalid/secret', 'VAULT-MARK');
  emit({
    method: 'Page.screencastFrame',
    sessionId: cast.session,
    params: { data: 'protected-frame', sessionId: 2 },
  });
  await flush(t, 0);
  assert.equal(stops.length, 1);
  stops[0].resolve({});
  await flush(t, 0);
  setURL('https://ordinary.invalid/page', 'ordinary');
  await flush(t, SAMPLE_GAP);
  await flush(t, 0);
  const resumed = [...calls].reverse().find((call) => call.method === 'Page.startScreencast');
  assert.ok(resumed);
  emit({
    method: 'Page.screencastFrame',
    sessionId: resumed.session,
    params: { data: 'resumed-frame', sessionId: 3 },
  });
  await flush(t, 0);
  await flush(t, 500);
  assert.ok(frames.some((frame) => frame.src.includes('resumed-frame')));
  setURL('https://protected.invalid/secret', 'VAULT-MARK');
  emit({
    method: 'Page.screencastFrame',
    sessionId: resumed.session,
    params: { data: 'later-protected', sessionId: 4 },
  });
  await flush(t, 0);
  assert.ok(stops.length >= 2);
  stops.at(-1).resolve({});
  await flush(t, 0);
  emit({
    method: 'Page.screencastFrame',
    sessionId: resumed.session,
    params: { data: 'OLD-CAST-AFTER-STOP', sessionId: 88 },
  });
  await flush(t, 0);
  await flush(t, 500);
  assert.ok(!frames.some((frame) => frame.src.includes('OLD-CAST-AFTER-STOP')));
  assert.ok(
    !calls.some(
      (call) => call.method === 'Page.screencastFrameAck' && call.params?.sessionId === 88
    )
  );
});

test('an ordinary screencast probes once per emitted frame and acks after the check', async (t) => {
  const { browser, calls, client, emit } = sharedIconBrowser(t);
  const frames = framesOf(browser);
  await client().attach();
  browser.port.watch('tab', { width: 100, height: 100 });
  await flush(t, 0);
  const cast = calls.find((call) => call.method === 'Page.startScreencast');
  const start = calls.length;
  for (const id of [1, 2, 3]) {
    emit({
      method: 'Page.screencastFrame',
      sessionId: cast.session,
      params: { data: `frame-${id}`, sessionId: id },
    });
    await flush(t, 0);
    await flush(t, 500);
  }
  assert.equal(frames.length, 3);
  const slice = calls.slice(start);
  const infos = slice.filter((call) => call.method === 'Target.getTargetInfo');
  const acks = slice.filter((call) => call.method === 'Page.screencastFrameAck');
  assert.equal(infos.length, 3);
  assert.equal(acks.length, 3);
  for (let i = 0; i < 3; i += 1) {
    const infoAt = slice.findIndex(
      (call, index) =>
        call.method === 'Target.getTargetInfo' &&
        slice.slice(0, index).filter((row) => row.method === 'Target.getTargetInfo').length === i
    );
    const ackAt = slice.findIndex(
      (call) => call.method === 'Page.screencastFrameAck' && call.params?.sessionId === i + 1
    );
    assert.ok(infoAt >= 0 && ackAt > infoAt);
  }
});

test('the #framed backstop drops a frame when #infos is already a protected URL', async (t) => {
  const protectedURL = 'https://protected.invalid/secret';
  const { browser, calls, client, setURL, emit } = sharedIconBrowser(t, iconSnapshot(), {
    tabURL: protectedURL,
  });
  const frames = framesOf(browser);
  await client().attach();
  setURL(protectedURL, 'VAULT-MARK');
  browser.port.watch('tab', { width: 100, height: 100 });
  await flush(t, 0);
  const cast = calls.find((call) => call.method === 'Page.startScreencast');
  assert.ok(cast);
  emit({
    method: 'Page.screencastFrame',
    sessionId: cast.session,
    params: { data: 'protected-infos-frame', sessionId: 1 },
  });
  await flush(t, 0);
  await flush(t, 500);
  assert.equal(frames.length, 0);
  assert.ok(calls.some((call) => call.method === 'Page.stopScreencast'));
  assert.equal(calls.filter((call) => call.method === 'Page.screencastFrameAck').length, 0);
});

test('a Target.getTargetInfo failure refuses the capture and drops any cached frame', async (t) => {
  const { browser, calls, client } = sharedIconBrowser(t, iconSnapshot(), {
    getTargetInfo: () => {
      throw new Error('Target.getTargetInfo failed');
    },
  });
  const frames = framesOf(browser);
  await client().attach();
  await assert.rejects(() => browser.port.screenshot('tab'), /not a tab SLICC is using/);
  assert.equal(counts(calls).shot, 0);
  assert.equal(counts(calls).snap, 0);
  assert.equal(frames.length, 0);
});

test('an ordinary capture probes once before the shot and once before storing the frame', async (t) => {
  const { browser, calls, client } = sharedIconBrowser(t);
  await client().attach();
  const before = counts(calls).info;
  await browser.port.screenshot('tab');
  const infoCalls = calls.filter((call) => call.method === 'Target.getTargetInfo').slice(before);
  assert.equal(infoCalls.length, 2);
  const shotAt = calls.findIndex((call) => call.method === 'Page.captureScreenshot');
  const infos = calls
    .map((call, index) => (call.method === 'Target.getTargetInfo' ? index : -1))
    .filter((index) => index >= 0);
  assert.ok(infos[0] < shotAt);
  assert.ok(infos[1] > shotAt);
  assert.match(await browser.port.screenshot('tab'), /^data:image\/jpeg/);
});

for (const url of ['https://ordinary.invalid/page', ...PROTECTED]) {
  test(`a tab the agent only attached to and read the frame tree of gets nothing from the panel: ${url}`, async (t) => {
    const snapshot = iconSnapshot({ url, links: [{ attributes: { rel: 'icon', href: icon } }] });
    const { browser, calls, client } = sharedIconBrowser(t, snapshot, { tabURL: url });
    const frames = framesOf(browser);
    const { connection, look } = client();
    await look();
    await finish(connection, 'open', url);
    await flush(t, 0);
    await flush(t, SHOT_GAP);
    await assert.rejects(() => browser.port.screenshot('tab'), /not a tab SLICC is using: tab/);
    browser.port.watch('tab', { width: 100, height: 100 })();
    browser.port.navigate('tab', 'https://ordinary.invalid/next');
    browser.port.activate('tab');
    browser.port.close('tab');
    await flush(t, 0);
    await flush(t, SHOT_GAP);
    assert.deepEqual(
      calls.map(({ method }) => method),
      ['Target.attachToTarget', 'Page.getFrameTree']
    );
    assert.deepEqual(browser.port.list(), []);
    assert.equal(frames.length, 0);
  });
}

for (const url of PROTECTED) {
  test(`a tab the agent created gets the panel's protected check before any capture: ${url}`, async (t) => {
    const snapshot = iconSnapshot({ url, links: [{ attributes: { rel: 'icon', href: icon } }] });
    const { browser, calls, client } = sharedIconBrowser(t, snapshot, { tabURL: url });
    const frames = framesOf(browser);
    await client().call('Target.createTarget', { url: 'about:blank' });
    await assert.rejects(() => browser.port.screenshot('tab'), /not a tab SLICC is using: tab/);
    const tallied = counts(calls);
    assert.ok(tallied.info >= 1, JSON.stringify(calls.map(({ method }) => method)));
    assert.deepEqual([tallied.shot, tallied.snap, tallied.metrics, frames.length], [0, 0, 0, 0]);
  });

  test(`a tab the agent read the frame tree of and then drove gets the panel's protected checks: ${url}`, async (t) => {
    const snapshot = iconSnapshot({ url, links: [{ attributes: { rel: 'icon', href: icon } }] });
    const { browser, calls, client, setURL, emit } = sharedIconBrowser(t, snapshot, {
      tabURL: url,
    });
    const frames = framesOf(browser);
    const { call, look } = client();
    const { sessionId } = await look();
    await call('Runtime.evaluate', { expression: '1' }, sessionId);
    await assert.rejects(() => browser.port.screenshot('tab'), /not a tab SLICC is using: tab/);
    const tallied = counts(calls);
    assert.ok(tallied.info >= 1, JSON.stringify(calls.map(({ method }) => method)));
    assert.deepEqual([tallied.shot, tallied.snap, tallied.metrics, frames.length], [0, 0, 0, 0]);
    browser.port.watch('tab', { width: 100, height: 100 });
    await flush(t, 0);
    const cast = calls.find((row) => row.method === 'Page.startScreencast');
    assert.ok(cast, JSON.stringify(calls.map(({ method }) => method)));
    emit({
      method: 'Page.screencastFrame',
      sessionId: cast.session,
      params: { data: 'driven-protected-frame', sessionId: 1 },
    });
    await flush(t, 0);
    await flush(t, 500);
    assert.equal(frames.length, 0);
    assert.equal(calls.filter((row) => row.method === 'Page.screencastFrameAck').length, 0);
    setURL('https://ordinary.invalid/page', 'ordinary');
    assert.match(await browser.port.screenshot('tab'), /^data:image\/jpeg/);
    assert.equal(counts(calls).shot, 1);
  });
}
