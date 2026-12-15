import assert from 'node:assert/strict';
import { test } from 'node:test';
import { bounded } from './guard-overhead.mjs';

const rounds = (guarded, unguarded) => ({
  guarded: Array(9).fill(guarded),
  unguarded: Array(9).fill(unguarded),
});

test('the guard overhead bound passes nine rounds whose median paired ratio is 9.99x or exactly 10x', () => {
  bounded('snapshot', rounds(999, 100), 2);
  bounded('snapshot', rounds(1000, 100), 2);
});

test('the guard overhead bound fails nine rounds of 1004 ms guarded and 100 ms unguarded, 10.04x, and says 10.04x rather than the 10.0x it rounds to', () => {
  assert.throws(() => bounded('snapshot', rounds(1004, 100), 2), {
    message:
      'snapshot took 10.04x unguarded, the median of 9 interleaved rounds after 2 warm-up rounds (median 1004 ms guarded, 100 ms unguarded); per round, guarded ms [1004,1004,1004,1004,1004,1004,1004,1004,1004], unguarded ms [100,100,100,100,100,100,100,100,100], ratios [10.04,10.04,10.04,10.04,10.04,10.04,10.04,10.04,10.04]',
  });
});

test('the guard overhead bound takes the median of each round’s own ratio, not the ratio of the two medians', () => {
  assert.throws(
    () =>
      bounded(
        'screenshot',
        {
          guarded: [1010, 1010, 1010, 1010, 2020, 900, 900, 900, 900],
          unguarded: [100, 100, 100, 100, 200, 1000, 1000, 1000, 1000],
        },
        2
      ),
    {
      message:
        /^screenshot took 10\.1x unguarded, .* \(median 1010 ms guarded, 200 ms unguarded\);/,
    }
  );
  bounded(
    'screenshot',
    {
      guarded: [990, 990, 990, 990, 1980, 2000, 2000, 2000, 2000],
      unguarded: [100, 100, 100, 100, 200, 50, 50, 50, 50],
    },
    2
  );
});
