import assert from 'node:assert/strict';

const LIMIT = 10;

export const median = (xs) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
export const ratios = ({ guarded, unguarded }) => guarded.map((g, i) => g / unguarded[i]);

export function bounded(name, sides, warmup) {
  const each = ratios(sides);
  const ratio = median(each);
  assert.ok(
    ratio <= LIMIT,
    `${name} took ${ratio}x unguarded, the median of ${each.length} interleaved rounds after ${warmup} warm-up rounds (median ${median(sides.guarded)} ms guarded, ${median(sides.unguarded)} ms unguarded); per round, guarded ms ${JSON.stringify(sides.guarded)}, unguarded ms ${JSON.stringify(sides.unguarded)}, ratios ${JSON.stringify(each)}`
  );
}
