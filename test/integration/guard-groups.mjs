import set from '@ai-ecoverse/slicc-browsers/guard-vectors.json' with { type: 'json' };

export const DROPPED_HISTORY = [
  'C8.protected-bfcache-restore',
  'C8.protected-bfcache-restore.history',
];

const requires = (vector) => [
  ...(vector.requires ?? []),
  ...(vector.trigger ?? []).flatMap((step) => step.requires ?? []),
];
export const MIXED = new Set(
  set.vectors
    .filter((vector) =>
      ['secureOrigin', 'protectedFrameDrivable'].every((c) => requires(vector).includes(c))
    )
    .map((vector) => vector.id)
);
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
GROUPS.mixed = [
  ...new Set(set.vectors.filter((vector) => MIXED.has(vector.id)).flatMap((v) => v.targets)),
];

export const groupTargets = (group) =>
  group === 'rest' ? ALL_TARGETS.filter((target) => !named.has(target)) : GROUPS[group];

export const rowKey = (id, target) => `${id}@${target}`;

export function partRows(targets, [index, count], group = undefined) {
  if (!Number.isInteger(count) || !Number.isInteger(index) || index < 1 || index > count)
    throw new TypeError(`part [${index}, ${count}] is not one of 1 to ${count}`);
  const keys = set.vectors
    .filter((vector) => MIXED.has(vector.id) === (group === 'mixed'))
    .flatMap((vector) =>
      vector.targets
        .filter((target) => targets.includes(target))
        .map((target) => rowKey(vector.id, target))
    )
    .sort();
  const part = new Set(keys.filter((_, at) => at % count === index - 1));
  for (const target of targets) for (const id of DROPPED_HISTORY) part.delete(rowKey(id, target));
  return part;
}
