import assert from 'node:assert/strict';
import test from 'node:test';
import {
  flush,
  ordinary,
  plainFrame,
  protectedOrigin,
  protocol,
} from './guard-ordering-fixture.mjs';

const methods = ['Page.getFrameTree', 'Page.getResourceTree'];
const privateValues = [
  'private-frame-label',
  'private-subpath',
  'private-query',
  'private-fragment',
];
function fixture(t, kind) {
  const wire = protocol(t);
  const root = { ...plainFrame('outer'), loaderId: 'outer-doc' };
  const entry = wire.target('outer', 'page', root);
  const url = protectedOrigin + '/private-subpath?private-query#private-fragment';
  const middle = {
    ...plainFrame('middle', root.id),
    loaderId: 'middle-doc',
    url,
    securityOrigin: protectedOrigin,
  };
  const child = {
    ...plainFrame('inner', middle.id),
    loaderId: 'inner-doc',
    url: kind,
    securityOrigin: protectedOrigin,
    name: 'private-frame-label',
    urlFragment: '#private-fragment',
    domainAndRegistry: 'private-frame-label',
  };
  const leaf = {
    ...plainFrame('leaf', middle.id),
    loaderId: 'leaf-doc',
    name: 'private-frame-label',
  };
  entry.tree = {
    frame: root,
    resources: [],
    childFrames: [
      {
        frame: middle,
        resources: [{ url, type: 'Document' }],
        childFrames: [
          { frame: child, resources: [{ url, type: 'Script' }] },
          { frame: leaf, resources: [] },
        ],
      },
    ],
  };
  return { wire, entry, child, root };
}
function clean(value) {
  assert.ok(
    privateValues.every((marker) => !JSON.stringify(value).includes(marker)),
    'private metadata must not be published'
  );
}
function observePolicy(guard) {
  const records = [];
  for (const op of ['command', 'reply']) {
    const original = guard.is[op];
    guard.is[op] = (facts) => {
      const result = original(facts);
      if (methods.includes(facts.method))
        records.push([op, facts.method, result.replyFilter ?? Boolean(result.result)]);
      return result;
    };
  }
  return records;
}
async function publicRead(t, kind, method, restoreLocalPath = false) {
  const { wire, entry } = fixture(t, kind);
  const session = await wire.attach('outer');
  const guard = wire.inner();
  if (restoreLocalPath)
    guard.projectTreeReply = (message, was) =>
      guard.deliver({
        id: message.id,
        sessionId: was.sessionId,
        result: { frameTree: guard.tree(message.result.frameTree, was.sessionId) },
      });
  const policy = observePolicy(guard);
  wire.hold((m) => m.method === method && m.id < 2 ** 30);
  const read = wire.request(method, {}, session);
  await flush();
  const pending = wire.held.find((m) => m.id === read.id);
  assert.ok(pending, 'the public ordinary root should be able to request the mixed tree');
  wire.release(pending, { result: { frameTree: entry.tree } });
  const answer = await read.answer;
  assert.deepEqual(
    policy,
    [
      ['command', method, 'frameTree'],
      ['reply', method, true],
    ],
    'a current engine reply projection is required'
  );
  assert.equal(answer.error, undefined);
  clean(answer);
  const [middle] = answer.result.frameTree.childFrames;
  const [hidden, leaf] = middle.childFrames;
  assert.equal(hidden.frame.url, 'chrome-error://chromewebdata/');
  assert.equal(hidden.frame.securityOrigin, '://');
  assert.equal(leaf.frame.url, ordinary, 'retain the independently ordinary document');
  assert.equal(
    leaf.frame.name,
    undefined,
    'a frame label supplied by the protected embedder is not ordinary document metadata'
  );
  const malformed = wire.request(method, {}, session);
  await flush();
  wire.release(
    wire.held.find((m) => m.id === malformed.id),
    { result: { diagnostic: 'private-frame-label' } }
  );
  const withheld = await malformed.answer;
  assert.match(withheld.error?.message ?? '', /^slicc: refused:/);
  clean(withheld);
}

test('restoring the BIOS-only mixed tree path fails the projection contract', {
  timeout: 5000,
}, async (t) => {
  await assert.rejects(
    publicRead(t, 'about:srcdoc', 'Page.getFrameTree', true),
    (error) =>
      error.code === 'ERR_ASSERTION' &&
      error.message.includes('a current engine reply projection is required')
  );
});

for (const kind of ['about:srcdoc', 'about:blank']) {
  for (const method of methods) {
    test(`a pre-existing mixed tree uses the released projection for ${method} with ${kind}`, {
      timeout: 5000,
    }, async (t) => {
      await publicRead(t, kind, method);
    });
  }
  test(`private tree evidence and frame events for ${kind} do not publish child metadata`, {
    timeout: 5000,
  }, async (t) => {
    const { wire, child } = fixture(t, kind);
    const session = await wire.attach('outer');
    const g = wire.inner();
    const nav = g.navs.get('outer');
    assert.equal(nav.admitted, true);
    const mark = wire.delivered.length;
    const read = g.call('Page.getFrameTree', {}, nav.session);
    assert.ok(g.evidence.has(read), 'the guard is tracking its private admitted navigation read');
    await read;
    assert.ok(
      g.scopes.get('outer').treeFrames.has(child.id),
      'private placement records the child'
    );
    assert.equal(
      wire.delivered.length,
      mark,
      'recording placement does not publish the private reply'
    );
    assert.equal((await wire.send('Page.enable', {}, session)).error, undefined);
    for (const sessionId of [nav.session, session]) {
      wire.emit({ method: 'Page.frameNavigated', sessionId, params: { frame: child } });
      await flush();
    }
    assert.ok(
      !wire.delivered
        .slice(mark)
        .some((e) => e.method === 'Page.frameNavigated' && e.params.frame?.id === child.id),
      'the protected child navigation is withheld'
    );
    clean(wire.delivered.slice(mark));
    assert.ok(wire.delivered.slice(mark).every((e) => e.sessionId !== nav.session));
  });
}
