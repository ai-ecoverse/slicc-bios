import set from '@ai-ecoverse/slicc-browsers/guard-vectors.json' with { type: 'json' };

export const ALL_TARGETS = [...new Set(set.vectors.flatMap((vector) => vector.targets))];
const dedicated = {
  seven: ['seven'],
  vault: ['vault'],
  'vault-x': ['vault-x'],
  idp: ['idp', 'idp-stg'],
};
const separate = new Set(Object.values(dedicated).flat());
export const GROUPS = {
  ...dedicated,
  apex: ALL_TARGETS.filter((name) => set.targets[name].host && !separate.has(name)),
};
const named = new Set(Object.values(GROUPS).flat());

export const SEVEN_LAGGING_PARTS = 6;

export function sevenLaggingVectors(part) {
  if (!Number.isInteger(part) || part < 1 || part > SEVEN_LAGGING_PARTS)
    throw new RangeError('unknown DevTools/Seven lagging part: ' + part);
  return set.vectors
    .filter((v) => v.targets.includes('seven'))
    .filter((_, index) => index % SEVEN_LAGGING_PARTS === part - 1);
}

export const groupTargets = (group) =>
  group === 'rest' ? ALL_TARGETS.filter((target) => !named.has(target)) : GROUPS[group];
