import assert from 'node:assert/strict';

const redirects = new Set(['C2.redirect-secret', 'C2.redirect-secret-mix']);
export const linkRedirect = (path, id) => path === 'link' && redirects.has(id);

export function protectedErrorCut(transport, { calls, events }) {
  if (calls.redirect?.result?.sessionEnded !== true) return false;
  const gone = new Set(
    events.filter((e) => e.method === 'Target.detachedFromTarget').map((e) => e.params.targetId)
  );
  return (transport ?? []).some(
    (commit, at) =>
      commit.method === 'Page.frameNavigated' &&
      commit.errorPage &&
      commit.unreachableProtected &&
      commit.target &&
      gone.has(commit.target) &&
      commit.sessionId &&
      transport
        .slice(at + 1)
        .some(
          (m) =>
            m.direction === 'out' &&
            m.method === 'Target.detachFromTarget' &&
            m.sessionId === commit.sessionId
        )
  );
}

const needsLiveSession = new Set([
  'fetchBodyAttempted',
  'networkBodyAttempted',
  'fetchBodyRefused',
  'networkBodyRefused',
  'extraLocation',
  'requestsTerminated',
]);

export function checkLinkRedirects(path, vectors, rows, evidence, variant) {
  const cuts = rows.filter((row) => linkRedirect(path, row.id));
  const expected = vectors.filter((v) => linkRedirect(path, v.id));
  assert.deepEqual(
    cuts.map((r) => `${r.id}@${r.target}`).sort(),
    expected.flatMap((v) => v.targets.map((target) => `${v.id}@${target}`)).sort()
  );
  for (const row of cuts) {
    const label = `${row.id}@${row.target}/${variant}`;
    assert.deepEqual(
      [row.transport, row.variant, row.control, row.live, row.errors],
      ['link', variant, 'pass', 'pass', []],
      label
    );
    assert.equal(
      evidence.get(row.id),
      true,
      `${label}: the protected-error root was detached and ended the probe session`
    );
    const { expected } = vectors.find((v) => v.id === row.id);
    for (const [check, want] of Object.entries(expected)) {
      const got = row.observations.guarded[check];
      if (got === 'incomplete' && needsLiveSession.has(check)) continue;
      assert.equal(got, check === 'sessionSurvives' ? false : want, `${label}: ${check}`);
    }
  }
  return cuts;
}
