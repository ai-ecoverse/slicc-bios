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

export const groupTargets = (group) =>
  group === 'rest' ? ALL_TARGETS.filter((target) => !named.has(target)) : GROUPS[group];
