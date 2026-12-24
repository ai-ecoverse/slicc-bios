import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { bash, dream, dreamer, ended, sh, willDream } from './dreams-fixture.mjs';
import { CLI, judged, laptop, notesIn, put, ROOT, seen } from './dreams-folders-fixture.mjs';

const FOLDERS = 30;
const NOTES = 100;
const STEP = 900_000;
const two = (at) => String(at).padStart(2, '0');
const EDITED = Array.from({ length: 10 }, (_, at) => `d${two(at)}`);

test('a dream over 3,000 notes in a folder of the real slicc CLI stays far below the agent’s limit for one step', {
  skip: !CLI,
  timeout: 90 * 60 * 1000,
}, async (t) => {
  const page = await dreamer(t);
  const { notes } = await laptop(t, page);
  const dir = join(notes, 'large');
  const root = `${ROOT}/large`;
  const before = {};
  for (let folder = 0; folder < FOLDERS; folder += 1)
    for (let at = 0; at < NOTES; at += 1)
      before[`d${two(folder)}/n${two(at)}.md`] = `# Note ${folder}.${at}\n\nan old line\n`;
  const after = Object.fromEntries(
    Object.entries(before).map(([path, text]) => [
      path.replace(/^d29/, 'e29'),
      EDITED.includes(path.slice(0, 3)) ? `${text}a new line\n` : text,
    ])
  );
  await put(dir, before);
  const times = [];
  const mark = (what) => times.push([what, Date.now()]);
  const call = (command, what) => ({ ...bash(command), first: () => mark(what) });
  const results = willDream(
    root,
    call(
      `${EDITED.map((at) => `echo "a new line" | tee -a ${at}/*.md`).join('; ')}; mv d29 e29`,
      'the copy is ready'
    ),
    call('cat d00/n00.md', 'the dream made its changes')
  );
  const spent = () => times.slice(1).map(([what, at], before) => [what, at - times[before][1]]);
  const told = () =>
    spent()
      .map(([what, ms]) => `${what}: ${Math.round(ms / 1000)} s`)
      .join('; ');
  const reached = (what, look) =>
    seen(dir, what, look, STEP).catch(async (error) => {
      const listed = await sh(page, 'cd /home/cone && memory dreams', 'cone').catch(String);
      throw new Error(
        `${error.message}; so far: ${told()}; results: ${results}; dreams: ${listed}`
      );
    });
  mark('asked');
  await dream(page, root, ['tee']);
  await reached('the dream made its changes', () => times.length > 2);
  await reached('the hidden folder was there', ({ hidden }) => hidden);
  mark('the old notes are saved');
  await reached('a note was in place', ({ size }) => size('e29/n00.md') !== null);
  mark('the new texts are written and checked');
  await reached('the hidden folder was gone', ({ hidden }) => !hidden);
  mark('all notes are in place');
  const { state, note } = await ended(page, root, STEP);
  mark('the result is checked');
  console.log(told());
  assert.equal(state, 'done', note);
  assert.deepEqual(results, [
    'a new line\n'.repeat(EDITED.length),
    `${before['d00/n00.md']}a new line\n`,
  ]);
  assert.equal(
    await judged(page, { root, dir, before, after, finished: true }),
    'all changes are there'
  );
  assert.equal(Object.keys(await notesIn(dir)).length, FOLDERS * NOTES);
  for (const [what, ms] of spent()) assert.ok(ms < STEP / 2, `${what}: ${ms} ms`);
});
