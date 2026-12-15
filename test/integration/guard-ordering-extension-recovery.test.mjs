import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PROTECTED } from '../../src/seed/guard.js';
import {
  failed,
  flush,
  ordinary,
  protectedOrigin,
  recoveryProtocol,
} from './guard-recovery-fixture.mjs';

async function knownTab(t, observed = true, id = 'known') {
  const wire = recoveryProtocol(t);
  wire.target(id);
  const original = await wire.connect();
  await original.attach(id);
  if (!observed) original.close();
  await flush();
  wire.blocked(id, observed);
  await flush();
  if (observed) original.close();
  await flush();
  return wire;
}

for (const [site, destination] of [
  ['seven', `${protectedOrigin}/os/`],
  ['vault', 'https://vault.sliccy.ai/page'],
]) {
  test(`a remembered extension error cannot issue a fresh session after an offline live ${site} commit`, {
    timeout: 5000,
  }, async (t) => {
    const wire = await knownTab(t);
    const stranded = await wire.connect();
    await stranded.attach('known');
    stranded.close();
    await flush();
    wire.commit('known', destination);
    await flush();
    const fresh = await wire.connect();
    for (const method of ['Target.getTargetInfo', 'Target.attachToTarget']) {
      const reply = await fresh.send(method, { targetId: 'known', flatten: true });
      assert.equal(reply.error?.message, PROTECTED);
      assert.equal(
        reply.result,
        undefined,
        'a live commit cannot produce recovery proof or a session'
      );
      assert.equal(JSON.stringify(reply).includes(destination), false);
    }
  });

  for (const [method, params] of [
    ['Page.enable', {}],
    ['Page.navigate', { url: ordinary }],
    ['Page.reload', {}],
    ['Page.navigateToHistoryEntry', { entryId: 1 }],
  ]) {
    test(`a fresh recalled extension session refuses ${method} after a live ${site} commit`, {
      timeout: 5000,
    }, async (t) => {
      const wire = await knownTab(t);
      const fresh = await wire.connect();
      const session = await fresh.attach('known');
      wire.commit('known', destination);
      await flush();
      const mark = wire.calls.length;
      for (const [read, result] of [
        [
          'Page.getFrameTree',
          {
            frameTree: {
              frame: { id: '0', url: 'chrome-error://chromewebdata/', securityOrigin: '://' },
            },
          },
        ],
        [
          'Page.getNavigationHistory',
          {
            currentIndex: 0,
            entries: [
              {
                id: 0,
                url: 'chrome-error://chromewebdata/',
                userTypedURL: 'chrome-error://chromewebdata/',
                title: '',
              },
            ],
          },
        ],
      ]) {
        const reply = await fresh.send(read, {}, session);
        if (reply.error) {
          assert.equal(reply.error.message, PROTECTED);
          assert.equal(reply.result, undefined);
        } else assert.deepEqual(reply, { id: reply.id, sessionId: session, result });
        for (const origin of [protectedOrigin, new URL(destination).origin])
          assert.equal(JSON.stringify(reply).includes(origin), false);
      }
      const refused = await fresh.send(method, params, session);
      assert.equal(refused.error?.message, PROTECTED);
      assert.equal(refused.result, undefined);
      assert.equal(
        wire.calls.slice(mark).some((call) => call.method === method),
        false,
        'the caller navigation never reaches the backend'
      );
    });
  }
}

test('a known extension tab without a recorded error can recover after fresh matching error-document evidence', async (t) => {
  const wire = await knownTab(t, false);
  const mark = wire.calls.length;
  const fresh = await wire.connect();
  const info = await fresh.send('Target.getTargetInfo', { targetId: 'known' });
  assert.equal(info.result?.targetInfo.url, protectedOrigin);
  assert.ok(!JSON.stringify(info).includes(failed));
  const session = await fresh.attach('known');
  assert.equal((await fresh.send('DOM.getDocument', {}, session)).error?.message, PROTECTED);
  assert.deepEqual(
    (await fresh.send('Target.getTargets')).result.targetInfos.map((t) => t.url),
    [protectedOrigin]
  );
  assert.ok(
    wire.calls.slice(mark).some((call) => call.method === 'Page.getFrameTree'),
    'the guard checks the document itself'
  );
});

test('a known extension tab retains recovery across fresh guards with an observed error', async (t) => {
  const wire = await knownTab(t);
  const metadata = await wire.connect();
  const info = await metadata.send('Target.getTargetInfo', { targetId: 'known' });
  assert.equal(info.error, undefined, 'a fresh connection can identify the stranded known tab');
  assert.equal(info.result.targetInfo.url, protectedOrigin);
  assert.equal(JSON.stringify(info).includes(failed), false);
  metadata.close();
  await flush();
  const recovery = await wire.connect();
  const session = await recovery.attach('known');
  for (const method of ['Runtime.evaluate', 'DOM.getDocument', 'Accessibility.getFullAXTree'])
    assert.match(
      (await recovery.send(method, {}, session)).error?.message ?? '',
      /^slicc: refused:/
    );
  const destination = `${ordinary}?recovered`;
  assert.equal(
    (await recovery.send('Page.navigate', { url: destination }, session)).error,
    undefined
  );
  recovery.close();
  await flush();
  const reader = await wire.connect();
  const attached = await reader.attach('known');
  const content = await reader.send(
    'Runtime.evaluate',
    { expression: 'location.href + document.title' },
    attached
  );
  assert.equal(content.error, undefined);
  assert.equal(content.result.result.value, `${destination} recovered`);
  assert.equal(
    (await reader.send('Accessibility.getFullAXTree', {}, attached)).result.nodes[0].name.value,
    'recovered'
  );
});

test('a protected error fetched by the guard is superseded by an independently read ordinary reconnect loader', async (t) => {
  const wire = recoveryProtocol(t);
  wire.target('withheld-commit');
  const first = await wire.connect();
  await first.attach('withheld-commit');
  wire.blocked('withheld-commit', false);
  const entry = wire.targets.get('withheld-commit');
  entry.info.url = 'chrome-error://chromewebdata/';
  assert.equal(
    (await first.send('Target.getTargetInfo', { targetId: 'withheld-commit' })).error,
    undefined
  );
  first.close();
  await flush();
  entry.info = { ...entry.info, url: ordinary, title: 'ordinary' };
  entry.tree.frame = {
    id: 'root-withheld-commit',
    url: ordinary,
    securityOrigin: new URL(ordinary).origin,
    loaderId: 'unobserved-ordinary',
  };
  const next = await wire.connect();
  const attached = await next.attach('withheld-commit');
  assert.equal((await next.send('Runtime.evaluate', {}, attached)).error, undefined);
  wire.commit('withheld-commit', ordinary);
  await flush();
  assert.equal((await next.send('Runtime.evaluate', {}, attached)).error, undefined);
});

test('an older error tree cannot re-record an error after the guard accepted an ordinary commit', async (t) => {
  const wire = recoveryProtocol(t);
  wire.target('late-error-tree');
  const first = await wire.connect();
  await first.attach('late-error-tree');
  wire.blocked('late-error-tree', false);
  wire.targets.get('late-error-tree').tree.frame.unreachableUrl = failed;
  assert.equal(
    (await first.send('Target.getTargetInfo', { targetId: 'late-error-tree' })).error,
    undefined
  );
  const gate = wire.pauseTree();
  t.after(gate.release);
  const pending = first.send('Target.getTargetInfo', { targetId: 'late-error-tree' });
  await gate.requested;
  wire.commit('late-error-tree', ordinary);
  await flush();
  gate.release();
  await pending;
  first.close();
  await flush();
  const next = await wire.connect();
  const attached = await next.attach('late-error-tree');
  assert.equal((await next.send('Runtime.evaluate', {}, attached)).error, undefined);
});

for (const change of [
  'changed notice',
  'live document',
  'missing loader',
  'missing origin',
  'changed target during read',
  'document opened during read',
])
  test(`a sealed extension inspection cannot cross ${change}`, { timeout: 5000 }, async (t) => {
    const wire = await knownTab(t);
    const entry = wire.targets.get('known');
    wire.announceAttach(change === 'changed notice' ? { title: 'another title' } : {});
    if (change === 'live document')
      entry.tree.frame = { ...entry.tree.frame, url: failed, securityOrigin: protectedOrigin };
    if (change === 'missing loader') delete entry.tree.frame.loaderId;
    if (change === 'missing origin') delete entry.tree.frame.securityOrigin;
    const fresh = await wire.connect();
    const gate = change.endsWith('during read') && wire.pauseTree();
    if (gate) t.after(gate.release);
    const mark = wire.calls.length;
    const pending = fresh.send('Target.getTargetInfo', { targetId: 'known' });
    if (gate) {
      await gate.requested;
      if (change === 'changed target during read') wire.commit('known', failed);
      else {
        const read = wire.calls.slice(mark).find((c) => c.method === 'Page.getFrameTree');
        wire.emit({
          method: 'Page.documentOpened',
          sessionId: read.sessionId,
          params: { frame: entry.tree.frame },
        });
      }
      gate.release();
    }
    const reply = await pending;
    assert.equal(reply.error?.message, PROTECTED);
    assert.equal(reply.result, undefined);
    const checks = wire.calls.slice(mark);
    const inspection = checks.find((c) => c.method === 'Page.getFrameTree');
    const release = checks.find((c) => c.method === 'Target.detachFromTarget');
    assert.ok(release?.params.sessionId, 'the private inspection session was released');
    if (change === 'changed notice') assert.equal(inspection, undefined);
    else assert.equal(inspection?.sessionId, release.params.sessionId);
    assert.ok(!fresh.delivered.some((m) => m.params?.sessionId === release.params.sessionId));
  });

test('a private attach notice during extension recovery does not hide a verified sealed tab', {
  timeout: 5000,
}, async (t) => {
  const wire = await knownTab(t);
  wire.announceAttach();
  const fresh = await wire.connect();
  const mark = wire.calls.length;
  const reply = await fresh.send('Target.getTargetInfo', { targetId: 'known' });
  const inspect = wire.calls.slice(mark).find((c) => c.method === 'Page.getFrameTree');
  assert.ok(inspect?.sessionId, 'the current root document was checked');
  assert.equal(reply.result?.targetInfo.url, protectedOrigin, 'only the failed origin is public');
  assert.ok(!fresh.delivered.some((m) => m.params?.sessionId === inspect.sessionId));
  const session = await fresh.attach('known');
  assert.notEqual(session, inspect.sessionId);
  assert.equal((await fresh.send('DOM.getDocument', {}, session)).error?.message, PROTECTED);
  const destination = ordinary + '?after-hop';
  assert.equal((await fresh.send('Page.navigate', { url: destination }, session)).error, undefined);
  fresh.close();
  const reader = await wire.connect();
  const ordinarySession = await reader.attach('known');
  const result = await reader.send(
    'Runtime.evaluate',
    { expression: 'document.title' },
    ordinarySession
  );
  assert.equal(result.result?.result.value, destination + ' recovered');
});

test('a previously unknown sealed extension tab is listed and attachable, never readable', async (t) => {
  const wire = recoveryProtocol(t);
  wire.target('unknown');
  wire.blocked('unknown', false);
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const connection = await wire.connect();
    assert.equal(
      (await connection.send('Target.getTargetInfo', { targetId: 'unknown' })).result.targetInfo
        .url,
      protectedOrigin
    );
    const session = await connection.attach('unknown');
    assert.equal(
      (await connection.send('Runtime.evaluate', { expression: 'document.title' }, session)).error
        ?.message,
      PROTECTED
    );
    connection.close();
    await flush();
  }
});

test('a known extension tab cannot admit a live protected document after reconnect', async (t) => {
  const wire = await knownTab(t);
  wire.targets.get('known').tree.frame = {
    id: 'root-known',
    url: `${protectedOrigin}/private`,
    securityOrigin: protectedOrigin,
    loaderId: 'protected-document',
  };
  const connection = await wire.connect();
  for (const method of [
    'Target.getTargetInfo',
    'Target.attachToTarget',
    'Target.activateTarget',
    'Target.closeTarget',
  ]) {
    const answer = await connection.send(method, { targetId: 'known', flatten: true });
    assert.match(answer.error?.message ?? '', /^slicc: refused:/);
    assert.equal(answer.result, undefined);
  }
});

test('extension recovery state is not lent to another tab', async (t) => {
  const wire = await knownTab(t);
  wire.target('other');
  wire.blocked('other', false);
  delete wire.targets.get('other').tree.frame.unreachableUrl;
  const connection = await wire.connect();
  assert.match(
    (await connection.send('Target.getTargetInfo', { targetId: 'other' })).error?.message ?? '',
    /^slicc: refused:/
  );
  assert.equal(
    (await connection.send('Target.getTargetInfo', { targetId: 'known' })).error,
    undefined
  );
});

test('extension recovery state is not lent to a replacement browser', async (t) => {
  const wire = await knownTab(t);
  wire.replaceBrowser();
  delete wire.targets.get('known').tree.frame.unreachableUrl;
  const connection = await wire.connect();
  assert.match(
    (await connection.send('Target.getTargetInfo', { targetId: 'known' })).error?.message ?? '',
    /^slicc: refused:/
  );
});

test('destroying a closed extension tab removes its recovery record', async (t) => {
  const wire = await knownTab(t);
  wire.emit({ method: 'Target.targetDestroyed', params: { targetId: 'known' } });
  delete wire.targets.get('known').tree.frame.unreachableUrl;
  const connection = await wire.connect();
  assert.match(
    (await connection.send('Target.getTargetInfo', { targetId: 'known' })).error?.message ?? '',
    /^slicc: refused:/
  );
});

test('a remembered extension error resolves an ordinary opener before recovery', async (t) => {
  const wire = await knownTab(t);
  wire.target('ordinary-opener');
  const entry = wire.targets.get('known');
  entry.info = { ...entry.info, openerId: 'ordinary-opener', canAccessOpener: true };
  const connection = await wire.connect();
  assert.equal(
    (await connection.send('Target.getTargetInfo', { targetId: 'known' })).error,
    undefined
  );
});

test('an admitted extension tab is ordinary again after an offline ordinary commit without an error commit', async (t) => {
  const wire = recoveryProtocol(t);
  wire.target('offline-return');
  const first = await wire.connect();
  await first.attach('offline-return');
  const entry = wire.targets.get('offline-return');
  entry.info = { ...entry.info, url: `${protectedOrigin}/private` };
  entry.tree.frame = { ...entry.tree.frame, url: entry.info.url, securityOrigin: protectedOrigin };
  assert.match(
    (await first.send('Target.getTargetInfo', { targetId: 'offline-return' })).error?.message ?? '',
    /^slicc: refused:/
  );
  first.close();
  await flush();
  wire.commit('offline-return', ordinary);
  const next = await wire.connect();
  const session = await next.attach('offline-return');
  assert.equal((await next.send('Runtime.evaluate', {}, session)).error, undefined);
});

for (const shape of ['missing root', 'protected child', 'protected opener']) {
  test(`a sealed extension top requires its own root proof, not an ordinary opener or child: ${shape}`, async (t) => {
    const id = shape === 'protected opener' ? 'opener-dependent' : 'known';
    const wire = await knownTab(t, true, id);
    const entry = wire.targets.get(id);
    if (shape === 'missing root') entry.tree = {};
    if (shape === 'protected child')
      entry.tree.childFrames = [
        {
          frame: {
            id: 'protected-child',
            parentId: `root-${id}`,
            url: `${protectedOrigin}/private`,
            securityOrigin: protectedOrigin,
          },
        },
      ];
    if (shape === 'protected opener') {
      wire.target('opener', `${protectedOrigin}/sign-in`);
      entry.info = { ...entry.info, openerId: 'opener', canAccessOpener: true };
    }
    const connection = await wire.connect();
    const info = await connection.send('Target.getTargetInfo', { targetId: id });
    if (shape === 'missing root') assert.equal(info.error?.message, PROTECTED);
    else {
      assert.equal(info.result?.targetInfo.url, protectedOrigin);
      const s = await connection.attach(id);
      assert.equal((await connection.send('DOM.getDocument', {}, s)).error?.message, PROTECTED);
    }
  });
}

for (const fresh of ['hint', 'client commit', 'own commit']) {
  test(`a remembered extension error requires a new document, not just new metadata: ${fresh}`, async (t) => {
    const wire = await knownTab(t);
    const entry = wire.targets.get('known');
    entry.info = { ...entry.info, url: ordinary, title: 'ordinary' };
    delete entry.tree.frame.unreachableUrl;
    const connection = await wire.connect();
    const session = await connection.attach('known');
    assert.match(
      (await connection.send('Runtime.evaluate', {}, session)).error?.message ?? '',
      /^slicc: refused:/
    );
    if (fresh === 'client commit') {
      await connection.send('Page.enable', {}, session);
      wire.emit({
        method: 'Page.frameNavigated',
        sessionId: session,
        params: {
          frame: {
            id: 'root-known',
            url: ordinary,
            securityOrigin: new URL(ordinary).origin,
            loaderId: 'client-hint',
          },
        },
      });
    } else if (fresh === 'own commit') {
      wire.commit('known', ordinary);
    } else {
      wire.emit({ method: 'Target.targetInfoChanged', params: { targetInfo: entry.info } });
    }
    await flush();
    const read = await connection.send('Runtime.evaluate', {}, session);
    if (fresh === 'own commit') assert.equal(read.error, undefined);
    else assert.match(read.error?.message ?? '', /^slicc: refused:/);
  });
}
