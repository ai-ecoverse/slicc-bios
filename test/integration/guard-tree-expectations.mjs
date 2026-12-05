import assert from 'node:assert/strict';

export function assertSealedTree(answer, { id, loaderId }, failed) {
  const origin = new URL(failed).origin;
  assert.equal(answer.error, undefined, JSON.stringify(answer));
  assert.deepEqual(answer.result, {
    frameTree: { frame: { id, loaderId, url: origin, unreachableUrl: origin, securityOrigin: '' } },
  });
}
