import assert from 'node:assert/strict';
import test from 'node:test';
import { SHOT_GAP } from '../../src/seed/browser.js';
import { counts, flush, framesOf, PROTECTED } from './browser-frame-guard-fixture.mjs';
import { iconSnapshot, sharedIconBrowser } from './fixtures/shared-dom-icon.mjs';

const icon = 'data:image/svg+xml,%3Csvg/%3E';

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
