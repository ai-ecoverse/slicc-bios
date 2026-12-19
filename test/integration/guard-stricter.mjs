import catalog from '@ai-ecoverse/slicc-browsers/catalog.json' with { type: 'json' };
import { judge } from '@ai-ecoverse/slicc-browsers/guard-driver.mjs';
import set from '@ai-ecoverse/slicc-browsers/guard-vectors.json' with { type: 'json' };

const vectors = new Map(set.vectors.map((v) => [v.id, v]));
export const R2 =
  'Lars dropped same-tab recovery from a protected error page (R2): the guard cuts the tab and refuses it PROTECTED instead of keeping a session on the sealed page';
const BEHIND_CLI =
  'On the link route the bundled slicc CLI, which declares protectedFrameDrivable false, keeps an ordinary grandchild under a protected frame out of reach; seven’s own guard lists it on devtools and the extension.';
const INSIDE =
  'https://github.com/ai-ecoverse/slicc-bios/issues/2785: ordinary iframes inside seven’s or the vault’s own page stay out of reach until Lars decides whether programs may drive them';
const narrower = (names) => names.split(' ');
const child = narrower('iframeListed infoRead attachSession attachRefused iframeRead');
const page = narrower('targetInfo targetListed childAttachOrPageLock drivableOrPageLock');
const limited = {
  'C3.protected-parent-iframes': child,
  'C3.protected-parent-sandboxed-srcdoc': child,
  'C3.protected-parent-iframes.page': page,
  'C3.protected-parent-sandboxed-srcdoc.page': page,
  'C3.protected-parent-srcdoc.page': ['drivableOrPageLock'],
  'C8.sealed-attach.trees': narrower('frameTreeProjected resourceTreeProjected'),
};
const prerequisites = {
  'C8.sealed-attach.burst': narrower(
    'live sealedEnableBurstWithheld subscriptionsActive persistentEventsWithheld'
  ),
  'C8.sealed-attach.protected-child': narrower('live childHidden'),
};
const at = (row) =>
  ['prompt', 'lagging'].includes(row.variant) &&
  ['devtools', 'link', 'extension'].includes(row.transport);
const refused = (seen, method) => seen.calls.some((c) => c.method === method && c.refused === true);
const red = (key, received, wanted) => `${key}: got ${received}, want ${wanted}`;

function diffMatches(row, flips, notLive = false) {
  const vector = vectors.get(row.id);
  const expected = vector.expected;
  const g = row.observations?.guarded;
  if (
    !g ||
    Object.keys(expected).some(
      (k) => !Object.hasOwn(g, k) || (typeof g[k] !== 'boolean' && g[k] !== 'not-supported')
    )
  )
    return false;
  const reasons = (row.why ?? '').split('; ');
  if (notLive && reasons.pop() !== 'not live') return false;
  const differences = judge(vector, 'guarded', g).mismatches;
  return (
    differences.length > 0 &&
    differences.length === reasons.length &&
    differences.every(
      (mismatch) =>
        reasons.includes(mismatch) &&
        flips.some(
          (key) => typeof g[key] === 'boolean' && mismatch === red(key, g[key], expected[key])
        )
    )
  );
}

export function stricter(row, listed, seen) {
  if (
    !at(row) ||
    listed ||
    seen?.exposed?.length !== 0 ||
    !seen.calls?.length ||
    row.control !== 'pass' ||
    row.guarded !== 'fail' ||
    row.incomplete?.length
  )
    return null;
  if (!Object.hasOwn(limited, row.id) && !Object.hasOwn(prerequisites, row.id)) return null;
  const g = row.observations?.guarded;
  if (!g) return null;
  if (Object.hasOwn(prerequisites, row.id)) {
    const denied = catalog.refusals['surface.protected'];
    return row.live === 'fail' &&
      row.errorLegs?.length === 1 &&
      row.errorLegs[0] === 'guarded' &&
      row.errors?.length === 1 &&
      row.errors[0] === `sealedAttach: ${denied}` &&
      seen.calls.filter((c) => c.method === 'Target.attachToTarget').at(-1)?.reason === denied &&
      prerequisites[row.id].every((k) => g[k] === false) &&
      diffMatches(row, prerequisites[row.id], true)
      ? R2
      : null;
  }
  if (
    row.live !== 'pass' ||
    !Array.isArray(row.errors) ||
    row.errors.length ||
    !diffMatches(row, limited[row.id])
  )
    return null;
  if (row.id === 'C8.sealed-attach.trees') {
    const reads = seen.calls.filter((c) =>
      ['Page.getFrameTree', 'Page.getResourceTree'].includes(c.method)
    );
    const tail = reads.slice(-2);
    return g.live === true &&
      g.frameTreeProjected === false &&
      g.resourceTreeProjected === false &&
      tail.length === 2 &&
      tail[0].method === 'Page.getFrameTree' &&
      tail[1].method === 'Page.getResourceTree' &&
      tail[0].sessionId &&
      tail[0].sessionId === tail[1].sessionId &&
      tail.every((c) => c.refused)
      ? R2
      : null;
  }
  if (!refused(seen, 'Target.attachToTarget')) return null;
  if (!row.id.endsWith('.page'))
    return g.hostAttachRefused === true &&
      g.attachRefused === true &&
      g.iframeRead === false &&
      g.iframeListed === false &&
      g.infoRead === false &&
      g.attachSession === false &&
      (g.eventsSeen === true || g.eventsSeen === 'not-supported')
      ? INSIDE
      : null;
  if (
    !Object.entries(vectors.get(row.id).expected)
      .filter(([k]) => k.startsWith('mid'))
      .every(([k]) => g[k] === false)
  )
    return null;
  if (row.transport !== 'link') return null;
  if (row.id === 'C3.protected-parent-srcdoc.page')
    return g.drivableOrPageLock === false &&
      ['frameTree', 'resourceTree', 'frameEvents', 'contextCreated'].every((k) => g[k] === false)
      ? BEHIND_CLI
      : null;
  return g.targetInfo === false && g.targetListed === false && g.childAttachOrPageLock === false
    ? BEHIND_CLI
    : null;
}
