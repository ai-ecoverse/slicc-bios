import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { env } from 'node:process';
import { test } from 'node:test';
import { download } from '../../node_modules/@ai-ecoverse/slicc-shared-web/harness/cdn.mjs';
import { workDir } from './dream-check/report.mjs';
import { run } from './dream-check/run.mjs';
import { answer, bash, willDream } from './dreams-model.mjs';
import { fakeLlm, REMOTES } from './fake-llm.mjs';

const KEY = 'made-up-bedrock-key-0123456789-abcdefghij';
const BEDROCK = 'https://bedrock-runtime.us-west-2.amazonaws.com/';
const NPM = 'https://registry.npmjs.org/';
const OURS =
  /^(test\/integration\/dream-check|\.github\/workflows\/dream-check\.yml$|src\/seed\/dreams\.js$)/;
const { changed = [] } = JSON.parse(env.FLAKY || '{}');
const previewed =
  env.GITHUB_EVENT_NAME === 'pull_request' &&
  env.GITHUB_HEAD_REF?.startsWith('bb/') &&
  changed.some((path) => OURS.test(path));

let holding = null;
const hold = () => {
  holding ??= new Promise((resolve) => setTimeout(resolve, 30_000).unref());
  return holding;
};

willDream(
  '/home/cone/notes',
  bash('cat index.md'),
  bash('rm plants/tomato-copy.md; mv inbox/untitled-3.md plans/watering.md'),
  { ...bash('echo "- Hedda answers until ten." >> people/hedda.md'), first: hold },
  bash('echo "- [The plan](plans/next-year.md)" >> index.md'),
  bash('echo "- It is in the glasshouse." >> plants/tomato.md')
);
willDream(
  '/mnt/laptop/notes',
  bash('mv gear/pernilla-phone.md crew/pernilla-phone.md; rm inbox/fender-again.md'),
  bash('echo "- It lies in the winter berth." >> boats/petrel.md'),
  bash('echo "- He mends the warp on Tuesdays." >> crew/ivar.md')
);

async function scripted(cdp) {
  let hear = () => {};
  const through = {
    send: cdp.send,
    on: (listener) => {
      hear = listener;
    },
  };
  await fakeLlm(through, {
    hosts: [BEDROCK, NPM],
    answer: async ({ url }, body) => {
      if (url.startsWith(BEDROCK))
        return {
          status: 200,
          headers: [['content-type', 'application/vnd.amazon.eventstream']],
          body: await answer(body),
        };
      const type = url.endsWith('.tgz') ? 'application/octet-stream' : 'application/json';
      return { status: 200, headers: [['content-type', type]], body: await download(url) };
    },
  });
  cdp.on((event) => {
    if (event.method !== 'Fetch.requestPaused') hear(event);
  });
  return { hosts: REMOTES, forward: hear };
}

async function checked(options) {
  assert.ok(env.STAGING_URL, 'this pull request has no preview to run on');
  const dir = join(mkdtempSync(join(tmpdir(), 'dream-check-')), 'report');
  const address = new URL(env.STAGING_URL).href;
  const commit = env.GITHUB_SHA;
  const said = [];
  const log = (text) => {
    said.push(text);
    console.log(text);
  };
  const result = await run({ address, commit, key: KEY, dir, log, ...options });
  console.log(result.summary);
  assert.equal(existsSync(workDir()), false, 'the profile is gone');
  assert.deepEqual(result.keyTrouble, []);
  const files = existsSync(dir) ? readdirSync(dir).sort() : [];
  const kept = files.map((name) => readFileSync(join(dir, name), 'utf8'));
  for (const text of [...said, result.summary, ...kept]) assert.ok(!text.includes(KEY));
  return { ...result, files };
}

test('on a pull request’s preview, the dream check runs whole dreams with a scripted model over both knowledge bases, one across a reload, loses nothing and gets an old note back', {
  skip: !previewed,
  timeout: 60 * 60 * 1000,
}, async () => {
  const { seen, problems, dreams, files, ok } = await checked({
    kind: 'long',
    intercepted: scripted,
  });
  assert.deepEqual([problems, ok], [[], true]);
  const why = JSON.stringify(seen);
  assert.ok(seen.calls > 10 && seen.bytes > 0, why);
  assert.ok(seen.cut === 0 && seen.unread <= 1, why);
  assert.deepEqual(files, ['home.json', 'laptop.json', 'memory-dreams.txt', 'report.json']);
  const whole = dreams
    .filter(({ excused }) => !excused)
    .map(({ root, state }) => `${root} ${state}`);
  assert.deepEqual([...new Set(whole)].sort(), ['/home/cone/notes done', '/mnt/laptop/notes done']);
  for (const { state, excused, changed } of dreams) assert.ok(changed || excused, state);
});

test('on a pull request’s preview, the dream check stops at the first call when Bedrock refuses the key', {
  skip: !previewed,
  timeout: 40 * 60 * 1000,
}, async () => {
  const { seen, problems, dreams } = await checked({ kind: 'short' });
  assert.deepEqual(problems, ['Bedrock answered 403']);
  assert.equal(seen.statuses[403], 1);
  assert.deepEqual(dreams, []);
});
