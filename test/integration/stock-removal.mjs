import assert from 'node:assert/strict';

export function removalMarkup(inner) {
  return (
    '<iframe id="owner" src="' +
    inner +
    '"></iframe><button id="remove">Remove frame</button><output id="state"></output><script>' +
    'const d=document,e=d.querySelector("#owner"),s=d.querySelector("#state"),k=crypto.getRandomValues(new Uint32Array(4)).join("-");s.dataset.document=k;' +
    'd.querySelector("#remove").onclick=()=>{if(e.ownerDocument!==d||e!==d.querySelector("#owner")||!e.isConnected)return;e.remove();if(!e.isConnected)s.value="removed:"+k;};</script>'
  );
}

async function frameEvent(page, name, match, action, signal) {
  let on, abort;
  const notified = new Promise((resolve, reject) => {
    on = (f) => {
      if (match(f)) resolve(f);
    };
    abort = () => reject(new Error('no matching ' + name));
    page.on(name, on);
    signal.addEventListener('abort', abort, { once: true });
  });
  try {
    const [frame] = await Promise.all([notified, action()]);
    return frame;
  } finally {
    page.off(name, on);
    signal.removeEventListener('abort', abort);
  }
}

export async function removalWorkflow(page, run, url, inner, traffic, progress) {
  const state = progress.state;
  const frame = await run('load cross-site removal fixture', (signal) =>
    frameEvent(
      page,
      'framenavigated',
      (f) => f.url() === inner && f.parentFrame() === page.mainFrame(),
      () => page.goto(url),
      signal
    )
  );
  const root = page.mainFrame();
  const original = traffic.summary();
  const sameParent = () => {
    const now = traffic.summary();
    return (
      root === page.mainFrame() &&
      original.confirmed &&
      now.confirmed &&
      !original.postGap &&
      !now.postGap &&
      ['actor', 'parent', 'nav', 'frame', 'loader'].every((k) => original[k] === now[k])
    );
  };
  state.stage = 'bind original parent frame and loader';
  assert.ok(sameParent(), 'the fixture has a matched public parent navigation and loader');
  const handle = await run('locate removal owner', () => page.$('#owner'));
  assert.ok(handle);
  try {
    await run('identify the owned frame', async () => {
      assert.ok(
        (await handle.contentFrame()) === frame,
        'the retained element owns the observed frame'
      );
    });
  } finally {
    await run('release owner handle', () => handle.dispose());
  }
  assert.ok(
    await run('read ordinary iframe', () =>
      frame.$eval('#inner', (e) => e.textContent === 'inner')
    ),
    'the frame contains its ordinary fixture marker'
  );
  const nonce = await run('identify original parent document', () =>
    page.$eval('#state', (e) => e.dataset.document)
  );
  assert.ok(nonce);
  const listed = () => {
    try {
      return page.frames().includes(frame);
    } catch {
      return null;
    }
  };
  const capture = async (which) => {
    const post = which === 'after';
    try {
      const image = await run(which + ' removal screenshot', () => {
        if (post) {
          assert.ok(
            state.physicalRemoval && sameParent(),
            'capture requires the original parent and verified removal'
          );
          state.listedAtPostCall = listed();
          state.detachAtPostCall = state.detachObserved;
        }
        traffic.begin(which);
        if (post) state.postApi = 'pending';
        return page.screenshot({ type: 'png' });
      });
      if (post) state.postApi = 'returned';
      assert.ok(
        traffic.match(which, image),
        'one matching public capture and returned PNG: ' + which
      );
    } catch (error) {
      const kind = progress.kind(error);
      if (post && state.postApi === 'pending')
        state.postApi = kind === 'error' ? 'client rejected' : kind;
      traffic.failed(which, !post || state.postApi === 'client rejected' ? error : undefined);
      throw error;
    }
  };
  await capture('before');
  const removed = () =>
    page.$eval(
      '#state',
      (e, key) =>
        e.dataset.document === key &&
        e.value === 'removed:' + key &&
        document.querySelector('#owner') === null,
      nonce
    );
  const detached = (f) => {
    if (f === frame) state.detachObserved = true;
  };
  state.stage = 'observe exact client frame detachment';
  state.detachObserved = false;
  page.on('framedetached', detached);
  try {
    await run('remove the exact iframe', () => page.click('#remove'));
    assert.ok(
      await run('confirm fixture removal', removed),
      'the original document removed the retained iframe'
    );
    assert.ok(sameParent(), 'the parent frame, loader and client page are unchanged');
    state.physicalRemoval = true;
    await capture('after');
    await run('confirm original document after capture', async () => {
      assert.ok(
        (await removed()) && sameParent(),
        'the capture returned on the original document with its removal marker'
      );
    });
    state.stage = 'check client frame detachment';
    assert.ok(
      state.detachObserved && listed() === false,
      'the client observed the exact frame detach and no longer lists it'
    );
  } finally {
    state.listedAtExit = listed();
    page.off('framedetached', detached);
  }
}
