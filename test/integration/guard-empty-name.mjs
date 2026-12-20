import vectors from '@ai-ecoverse/slicc-browsers/guard-vectors.json' with { type: 'json' };
import { PROTECTED } from '../../src/seed/guard.js';

const ISSUE =
  'https://github.com/ai-ecoverse/slicc-browsers/issues/662: both binding forms are required; the unscoped binding worked, but the pinned engine refused the explicitly empty executionContextName before the destination probe.';
const cases = new Map(
  vectors.vectors
    .filter((v) => ['E7.touched-tab.frames', 'E7.touched-tab.navigation'].includes(v.id))
    .map((v) => [v.id, v])
);
export const touchedBinding = (row) => cases.has(row.id);

export function emptyNameGap(row, seen, listed) {
  const vector = cases.get(row.id);
  if (
    !vector ||
    vectors.setVersion !== '1.84.4' ||
    !['devtools', 'extension'].includes(row.transport) ||
    listed ||
    seen?.exposed?.length !== 0 ||
    row.control !== 'pass' ||
    row.guarded !== 'fail' ||
    row.live !== 'fail' ||
    row.incomplete?.length
  )
    return null;
  if (
    row.errors?.length !== 1 ||
    row.errors[0] !== `clientTools: ${PROTECTED}` ||
    row.errorLegs?.join() !== 'guarded'
  )
    return null;
  const mismatches = Object.entries(vector.expected)
    .filter(([, want]) => want === true)
    .map(([name]) => `${name}: got false, want true`);
  if (
    row.why !== [...mismatches, 'not live'].join('; ') ||
    !Object.keys(vector.expected).every((k) => row.observations?.guarded?.[k] === false)
  )
    return null;
  const calls = seen.calls.filter((c) => c.method === 'Runtime.addBinding');
  const [wide, empty] = calls;
  if (
    calls.length !== 2 ||
    !wide.unscoped ||
    !wide.accepted ||
    !wide.sessionId ||
    wide.sessionId !== empty.sessionId ||
    !empty.emptyWorld ||
    empty.reason !== PROTECTED ||
    empty.code !== -32000
  )
    return null;
  if (
    !wide.bindingName?.startsWith('touchedWide_') ||
    empty.bindingName !== wide.bindingName.replace('touchedWide_', 'touchedEmpty_')
  )
    return null;
  const installs = seen.bindingForwards;
  if (
    installs?.length !== 1 ||
    installs[0].sessionId !== wide.sessionId ||
    installs[0].params?.name !== wide.bindingName ||
    !Number.isSafeInteger(installs[0].params.executionContextId) ||
    installs[0].params.executionContextId <= 0 ||
    Object.keys(installs[0].params).length !== 2
  )
    return null;
  return ISSUE;
}
