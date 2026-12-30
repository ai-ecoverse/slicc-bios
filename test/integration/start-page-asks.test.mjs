import assert from 'node:assert/strict';
import { test } from 'node:test';
import { untilOpen, WAITS } from '../../src/sw/open.js';

test('the start page asks for SLICC three times, longer apart each time, and then gives up with an error', async () => {
  const events = [];
  await assert.rejects(
    untilOpen(() => events.push('asked'), {
      again: () => events.push('said so'),
      sleep: async (ms) => events.push(ms),
    }),
    /^Error: the browser didn’t open SLICC within 53 s, although the page asked 3 times$/
  );
  const [first, second, third] = WAITS;
  assert.deepEqual(events, ['asked', first, 'said so', 'asked', second, 'said so', 'asked', third]);
  assert.ok(third > 30000, 'the service worker’s own error after 30 s gets through');
});

test('the start page waits between two requests', async () => {
  const at = [];
  const start = performance.now();
  await assert.rejects(untilOpen(() => at.push(performance.now() - start), { waits: [40, 1] }));
  assert.equal(at.length, 2);
  assert.ok(at[1] - at[0] >= 35, `asked at ${at}`);
});
