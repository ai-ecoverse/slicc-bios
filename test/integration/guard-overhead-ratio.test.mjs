import assert from 'node:assert/strict';
import { test } from 'node:test';
import { bounded, END_TO_END, LIMITS } from './guard-overhead.mjs';

const rounds = (guarded, unguarded) => ({
  guarded: Array(9).fill(guarded),
  unguarded: Array(9).fill(unguarded),
});
const EVAL = rounds(400, 4);

test('the guard overhead limits are 6x for a snapshot and 4.5x for a screenshot beyond a same-round eval, and 15x end to end', () => {
  assert.deepEqual(LIMITS, { snapshot: 6, screenshot: 4.5 });
  assert.equal(END_TO_END, 15);
});

test('a slowdown on every guarded call, eval included, that takes a screenshot past 15x end to end fails, though its cost beyond the eval stays the same', () => {
  assert.throws(() => bounded('screenshot', rounds(553 + 600, 76), rounds(400 + 600, 4), 2), {
    message:
      /^screenshot took 15\.17x unguarded end to end, above 15x: the median of 9 interleaved rounds after 2 warm-up rounds of guarded \/ unguarded \(median 1153 ms guarded, 76 ms unguarded\); per round, /,
  });
  bounded('screenshot', rounds(1140, 76), rounds(400 + 587, 4), 2);
});

test('the bound takes each round’s own cost through the guard: guarded, less the same round’s guarded eval, plus its unguarded eval, over unguarded; 6x passes and 6.01x fails', () => {
  assert.equal(bounded('snapshot', rounds(996, 100), EVAL, 2), 6);
  assert.throws(() => bounded('snapshot', rounds(997, 100), EVAL, 2), {
    message:
      /^snapshot's own cost through the guard took 6\.01x its cost unguarded, above 6x: the median of 9 interleaved rounds after 2 warm-up rounds of \(guarded snapshot − guarded eval \+ unguarded eval\) \/ unguarded snapshot, .*\(median 997 ms guarded, 100 ms unguarded, eval 400 ms guarded, 4 ms unguarded, plain ratio 9\.97x\); per round, .* ratios \[6\.01,/,
  });
});

test('a runner that slows every call through seven, eval included, leaves the bound where it was', () => {
  const quiet = bounded('screenshot', rounds(553, 76), EVAL, 2);
  const loaded = bounded('screenshot', rounds(553 + 300, 76), rounds(400 + 300, 4), 2);
  assert.equal(loaded, quiet);
});

test('the bound takes the median of the rounds, so one slow round doesn’t decide it', () => {
  const sides = rounds(553, 76);
  sides.guarded[4] = 5000;
  assert.ok(bounded('screenshot', sides, EVAL, 2) < 3);
});

test('CI’s loaded run that flipped the old 10x bound (#1465, run 50438304025: screenshot 10.68x) passes, and its retry gives a similar ratio', () => {
  const loaded = bounded(
    'screenshot',
    {
      guarded: [526, 532, 1102, 808, 992, 934, 881, 594, 512],
      unguarded: [66.3, 59.4, 80.2, 66.4, 92.9, 71.8, 73.9, 76.7, 70],
    },
    {
      guarded: [405, 444, 686, 567, 689, 817, 667, 673, 386],
      unguarded: [4.5, 5.3, 6.2, 6.5, 10.8, 10.1, 20, 12, 4],
    },
    2
  );
  const retry = bounded(
    'screenshot',
    {
      guarded: [475, 474, 488, 502, 501, 485, 570, 563, 548],
      unguarded: [66.2, 88.1, 68.9, 70.8, 68.5, 84.2, 69, 66.9, 74.2],
    },
    {
      guarded: [363, 405, 372, 380, 372, 381, 379, 416, 454],
      unguarded: [3.6, 4.2, 3.6, 3.1, 3.2, 3.4, 3.9, 3.8, 5.1],
    },
    2
  );
  assert.ok(loaded < 2.5 && retry < 2.5, `${loaded} and ${retry}`);
});

test('a guard that makes a screenshot or a snapshot slower by itself fails the bound', () => {
  assert.throws(() => bounded('screenshot', rounds(553 + 250, 76), EVAL, 2), /above 4\.5x/);
  assert.throws(() => bounded('snapshot', rounds(971 + 300, 140), EVAL, 2), /above 6x/);
  assert.throws(
    () => bounded('snapshot', rounds(971, 140), EVAL, 2, 0),
    /has a guard overhead limit/
  );
});
