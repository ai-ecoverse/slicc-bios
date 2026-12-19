import assert from 'node:assert/strict';

export const LIMITS = { snapshot: 6, screenshot: 4.5 };
export const END_TO_END = 15;

export const median = (xs) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
export const ratios = ({ guarded, unguarded }) => guarded.map((g, i) => g / unguarded[i]);
const round2 = (x) => Math.round(x * 100) / 100;

export function own(sides, control) {
  return sides.guarded.map(
    (g, i) => (g - control.guarded[i] + control.unguarded[i]) / sides.unguarded[i]
  );
}

export function bounded(name, sides, control, warmup, limit = LIMITS[name]) {
  assert.ok(limit > 0, `${name} has a guard overhead limit`);
  const each = own(sides, control);
  const ratio = median(each);
  assert.ok(
    ratio <= limit,
    `${name}'s own cost through the guard took ${round2(ratio)}x its cost unguarded, above ${limit}x: the median of ${each.length} interleaved rounds after ${warmup} warm-up rounds of (guarded ${name} − guarded eval + unguarded eval) / unguarded ${name}, so the CLI start, the link and the attach that every guarded call pays, and a loaded runner slows, are left out (median ${median(sides.guarded)} ms guarded, ${median(sides.unguarded)} ms unguarded, eval ${median(control.guarded)} ms guarded, ${median(control.unguarded)} ms unguarded, plain ratio ${round2(median(ratios(sides)))}x); per round, guarded ms ${JSON.stringify(sides.guarded)}, unguarded ms ${JSON.stringify(sides.unguarded)}, eval guarded ms ${JSON.stringify(control.guarded)}, eval unguarded ms ${JSON.stringify(control.unguarded)}, ratios ${JSON.stringify(each.map(round2))}`
  );
  const whole = ratios(sides);
  const plain = median(whole);
  assert.ok(
    plain <= END_TO_END,
    `${name} took ${round2(plain)}x unguarded end to end, above ${END_TO_END}x: the median of ${whole.length} interleaved rounds after ${warmup} warm-up rounds of guarded / unguarded (median ${median(sides.guarded)} ms guarded, ${median(sides.unguarded)} ms unguarded); per round, guarded ms ${JSON.stringify(sides.guarded)}, unguarded ms ${JSON.stringify(sides.unguarded)}, ratios ${JSON.stringify(whole.map(round2))}`
  );
  return ratio;
}
