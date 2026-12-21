import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PROTECTED } from '../../src/seed/guard.js';
import { NTFY } from '../../src/seed/ntfy.js';
import { IDNA_ZONE, passed, refused } from './guard-fake.mjs';
import {
  CAST,
  canvas,
  emitted,
  mixedBrowser,
  painted,
  SEVEN_FRAME,
  settled,
} from './guard-mixed-fixture.mjs';

const REFUSED = /^slicc: refused: /;
const LATE = {
  id: 'late',
  parentId: 'top',
  url: 'https://vault.sliccy.ai/late',
  securityOrigin: 'https://vault.sliccy.ai',
  loaderId: 'late-1',
};

test('a screenshot of a page that embeds the vault comes back with the vault’s box blanked', async (t) => {
  const fills = canvas(t);
  const browser = mixedBrowser(t);
  const session = await browser.attach('top');
  const shot = await passed(browser, 'Page.captureScreenshot', { format: 'png' }, session);
  assert.deepEqual(painted(shot.result.data), {
    type: 'image/png',
    fills: [[32, 32, 96, 64]],
  });
  assert.deepEqual(fills, [[32, 32, 96, 64]]);
  const clip = { x: 0, y: 0, width: 400, height: 300, scale: 1 };
  await passed(
    browser,
    'Page.captureScreenshot',
    { format: 'jpeg', quality: 50, clip, captureBeyondViewport: true },
    session
  );
  const [, sent] = browser.forwarded('Page.captureScreenshot');
  assert.equal(sent.params.captureBeyondViewport, false, 'a clip inside the view is shot in place');
});

test('a screenshot of a page that embeds seven keeps seven’s pixels, and a plain page is never repainted', async (t) => {
  const fills = canvas(t);
  const browser = mixedBrowser(t, { child: SEVEN_FRAME });
  const session = await browser.attach('top');
  const shot = await passed(browser, 'Page.captureScreenshot', {}, session);
  assert.equal(shot.result.data, browser.scene.shot);
  const plain = mixedBrowser(t, { child: null });
  const other = await plain.attach('top');
  assert.equal(
    (await passed(plain, 'Page.captureScreenshot', {}, other)).result.data,
    plain.scene.shot
  );
  await passed(plain, 'Page.captureSnapshot', {}, other);
  assert.deepEqual(fills, []);
});

test('a mixed page keeps its ntfy frame unreadable and blanks its box in a screenshot', async (t) => {
  canvas(t);
  const child = `${NTFY}/topic`;
  const browser = mixedBrowser(t, { child });
  const session = await browser.attach('top');
  const tree = await passed(browser, 'Page.getFrameTree', {}, session);
  assert.equal(tree.result.frameTree.childFrames[0].frame.url, NTFY);
  await refused(
    browser,
    'Page.getResourceContent',
    { frameId: 'child', url: child },
    session,
    PROTECTED
  );
  const shot = await passed(browser, 'Page.captureScreenshot', { format: 'png' }, session);
  assert.notEqual(
    shot.result.data,
    browser.scene.shot,
    'the client never receives the raw screenshot'
  );
  assert.deepEqual(painted(shot.result.data).fills, [[32, 32, 96, 64]]);
  await refused(browser, 'Page.printToPDF', {}, session, REFUSED);
});

test('a screencast paints over an HTTPS ntfy frame', async (t) => {
  canvas(t);
  const browser = mixedBrowser(t, { child: `${NTFY}/topic` });
  const session = await browser.attach('top');
  await passed(browser, 'Page.startScreencast', { format: 'png' }, session);
  await emitted(browser, session, 'Page.screencastFrame', {
    data: browser.scene.shot,
    sessionId: 1,
    metadata: CAST,
  });
  const [frame] = browser.events('Page.screencastFrame');
  assert.notEqual(frame.params.data, browser.scene.shot, 'the client never receives the raw frame');
  assert.deepEqual(painted(frame.params.data).fills, [[32, 32, 96, 64]]);
});

for (const { origin, frameOrigin, seven } of IDNA_ZONE) {
  test(`one-label zone hosts that fail IDNA: a mixed page with a frame at ${origin}`, async (t) => {
    canvas(t);
    const url = `${origin}/document`;
    const child = {
      id: 'child',
      parentId: 'top',
      url,
      securityOrigin: origin,
      loaderId: 'child-1',
    };
    const browser = mixedBrowser(t, { child: null, frames: [child] });
    const session = await browser.attach('top');
    const tree = await passed(browser, 'Page.getFrameTree', {}, session);
    assert.equal(tree.result.frameTree.childFrames[0].frame.url, frameOrigin);
    await refused(browser, 'Page.createIsolatedWorld', { frameId: 'child' }, session, REFUSED);
    await refused(browser, 'Page.getResourceContent', { frameId: 'child', url }, session, REFUSED);
    const shot = await passed(browser, 'Page.captureScreenshot', {}, session);
    if (seven) assert.equal(shot.result.data, browser.scene.shot);
    else assert.deepEqual(painted(shot.result.data).fills, [[32, 32, 96, 64]]);
  });
}

test('a PDF that would need the vault blanked is refused; one of a page with a seven frame prints', async (t) => {
  const browser = mixedBrowser(t);
  const session = await browser.attach('top');
  await refused(browser, 'Page.printToPDF', {}, session, REFUSED);
  await refused(browser, 'Page.captureSnapshot', {}, session, REFUSED);
  await refused(browser, 'LayerTree.makeSnapshot', { layerId: '1' }, session, REFUSED);
  const seven = mixedBrowser(t, { child: SEVEN_FRAME });
  const other = await seven.attach('top');
  const printed = await passed(seven, 'Page.printToPDF', { transferMode: 'ReturnAsBase64' }, other);
  assert.equal(printed.result.data, 'JVBERi0=');
  seven.replies.set('Page.printToPDF', () => ({ stream: 'pdf-stream' }));
  await passed(seven, 'Page.printToPDF', { transferMode: 'ReturnAsStream' }, other);
  seven.replies.set('IO.read', () => ({ data: 'JVBERi0=', eof: true }));
  await passed(seven, 'IO.read', { handle: 'pdf-stream' }, other);
});

test('a screenshot the guard can’t measure, or that the page changes under, is refused', async (t) => {
  canvas(t);
  const browser = mixedBrowser(t);
  const session = await browser.attach('top');
  delete browser.scene.owners.child;
  await refused(browser, 'Page.captureScreenshot', {}, session, REFUSED);
  browser.scene.owners.child = 11;
  browser.replies.set('Page.getFrameTree', () => ({}));
  await refused(browser, 'Page.captureScreenshot', {}, session, REFUSED);
  browser.replies.set('Page.getFrameTree', () => ({ error: { message: 'gone' } }));
  await refused(browser, 'Page.captureScreenshot', {}, session, REFUSED);
  const plain = mixedBrowser(t, { child: null });
  const other = await plain.attach('top');
  const arrive = (into) => {
    into.targets.get('top').frames.push(LATE);
    into.emit({
      method: 'Page.frameAttached',
      sessionId: into.guardian('top'),
      params: { frameId: 'late', parentFrameId: 'top' },
    });
  };
  plain.replies.set('Page.captureScreenshot', () => {
    arrive(plain);
    plain.scene.owners.late = 12;
    plain.scene.boxes[12] = { x: 1, y: 2, width: 3, height: 4, left: 0, top: 0, flat: true };
    return { data: plain.scene.shot };
  });
  const late = await plain.request('Page.captureScreenshot', {}, other);
  assert.match(late.error?.message ?? '', REFUSED, 'a frame that arrived during the shot');
  const archived = mixedBrowser(t, { child: null });
  const third = await archived.attach('top');
  archived.replies.set('Page.captureSnapshot', () => {
    arrive(archived);
    return { data: 'mhtml' };
  });
  const again = await archived.request('Page.captureSnapshot', {}, third);
  assert.match(again.error?.message ?? '', REFUSED, 'an archive of a page that turned mixed');
  const swapped = mixedBrowser(t, { child: null });
  swapped.targets.get('top').frames.push({ id: 'blank', parentId: 'top', url: 'about:blank' });
  const fourth = await swapped.attach('top');
  swapped.replies.set('Page.captureScreenshot', () => {
    const frames = swapped.targets.get('top').frames;
    frames.splice(
      frames.findIndex((frame) => frame.id === 'blank'),
      1
    );
    swapped.page('blank', LATE.url, { type: 'iframe', parentId: 'top', parentFrameId: 'top' });
    return { data: swapped.scene.shot };
  });
  const moved = await swapped.request('Page.captureScreenshot', {}, fourth);
  assert.match(
    moved.error?.message ?? '',
    REFUSED,
    'a child that moved out of process unannounced'
  );
});

test('a screencast frame the guard can’t repaint is dropped and acknowledged', async (t) => {
  const browser = mixedBrowser(t);
  const session = await browser.attach('top');
  await passed(browser, 'Page.startScreencast', {}, session);
  await emitted(browser, session, 'Page.screencastFrame', {
    data: browser.scene.shot,
    sessionId: 9,
    metadata: CAST,
  });
  assert.deepEqual(browser.events('Page.screencastFrame'), []);
  assert.deepEqual(
    browser.internal('Page.screencastFrameAck').map((m) => m.params.sessionId),
    [9]
  );
});

test('a screencast of a page that embeds the vault blanks each frame; a frame shot as the layout moved is dropped and acknowledged', async (t) => {
  const fills = canvas(t);
  const browser = mixedBrowser(t);
  const session = await browser.attach('top');
  await passed(browser, 'Page.startScreencast', { format: 'png', everyNthFrame: 1 }, session);
  const frame = (id) => ({ data: browser.scene.shot, sessionId: id, metadata: CAST });
  await emitted(browser, session, 'Page.screencastFrame', frame(1));
  const [first] = browser.events('Page.screencastFrame');
  assert.deepEqual(painted(first.params.data).fills, [[32, 32, 96, 64]]);
  await passed(browser, 'Page.screencastFrameAck', { sessionId: 1 }, session);
  browser.scene.boxes[11] = { x: 40, y: 32, width: 96, height: 64, left: 0, top: 0, flat: true };
  await emitted(browser, session, 'Page.screencastFrame', frame(2));
  assert.equal(browser.events('Page.screencastFrame').length, 1);
  assert.deepEqual(
    browser.internal('Page.screencastFrameAck').map((m) => m.params.sessionId),
    [2]
  );
  await refused(browser, 'Page.screencastFrameAck', { sessionId: 2 }, session, REFUSED);
  await emitted(browser, session, 'Page.screencastFrame', frame(3));
  assert.equal(browser.events('Page.screencastFrame').length, 2);
  await passed(browser, 'Page.stopScreencast', {}, session);
  assert.equal(fills.length, 2);
  const plain = mixedBrowser(t, { child: null });
  const other = await plain.attach('top');
  await passed(plain, 'Page.startScreencast', {}, other);
  await emitted(plain, other, 'Page.screencastFrame', {
    data: plain.scene.shot,
    sessionId: 4,
    metadata: CAST,
  });
  assert.equal(plain.events('Page.screencastFrame')[0].params.data, plain.scene.shot);
});

test('a page that embeds seven cross-site, which embeds the vault, comes back with the vault blanked inside seven’s box', async (t) => {
  const fills = canvas(t);
  const browser = mixedBrowser(t, { child: null });
  browser.page('seven-frame', SEVEN_FRAME, {
    type: 'iframe',
    parentId: 'top',
    parentFrameId: 'top',
    frames: [
      {
        id: 'seven-frame',
        parentId: 'top',
        url: SEVEN_FRAME,
        securityOrigin: 'https://seven.sliccy.ai',
        loaderId: 'seven-1',
      },
      {
        id: 'vault-in-seven',
        parentId: 'seven-frame',
        url: 'https://vault.sliccy.ai/unlock',
        securityOrigin: 'https://vault.sliccy.ai',
        loaderId: 'vault-1',
      },
    ],
  });
  Object.assign(browser.scene.owners, { 'seven-frame': 20, 'vault-in-seven': 21 });
  Object.assign(browser.scene.boxes, {
    20: { x: 100, y: 100, width: 300, height: 200, left: 2, top: 3, flat: true },
    21: { x: 10, y: 20, width: 50, height: 40, left: 0, top: 0, flat: true },
  });
  browser.page('ads', 'https://cross.test/ad', { type: 'iframe', parentId: 'top' });
  browser.page('inner-ad', 'https://other.test/ad', { type: 'iframe', parentId: 'ads' });
  const session = await browser.attach('top');
  browser.replies.set('Page.getFrameTree', (_, sessionId) => {
    const target = browser.sessions.get(sessionId)?.targetId;
    if (target === 'ads') return { error: { message: 'detached' } };
    const frames = browser.targets.get(target).frames;
    const nodes = new Map(frames.map((frame) => [frame.id, { frame }]));
    for (const frame of frames) {
      const parent = nodes.get(frame.parentId);
      if (parent) parent.childFrames = [...(parent.childFrames ?? []), nodes.get(frame.id)];
    }
    return { frameTree: nodes.get(frames.find((frame) => !nodes.has(frame.parentId)).id) };
  });
  const shot = await passed(browser, 'Page.captureScreenshot', {}, session);
  assert.deepEqual(painted(shot.result.data).fills, [[112, 123, 50, 40]]);
  browser.scene.boxes[20].flat = false;
  await refused(browser, 'Page.captureScreenshot', {}, session, REFUSED);
  browser.replies.set('Target.attachToTarget', ({ targetId }) =>
    targetId === 'seven-frame'
      ? { error: { message: 'no' } }
      : { sessionId: browser.open(targetId, undefined, 'guard') }
  );
  await refused(browser, 'Page.captureScreenshot', {}, session, REFUSED);
  await settled(browser);
  assert.equal(fills.length, 1);
});
