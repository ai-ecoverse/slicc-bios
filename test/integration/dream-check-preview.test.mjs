import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { env } from 'node:process';
import { test } from 'node:test';
import { download } from '../../node_modules/@ai-ecoverse/slicc-shared-web/harness/cdn.mjs';
import { workDir } from './dream-check/report.mjs';
import { run } from './dream-check/run.mjs';
import { eventFrame, fakeLlm, REMOTES } from './fake-llm.mjs';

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

const said = (text) =>
  Buffer.concat([
    eventFrame('messageStart', { role: 'assistant' }),
    eventFrame('contentBlockDelta', { contentBlockIndex: 0, delta: { text } }),
    eventFrame('contentBlockStop', { contentBlockIndex: 0 }),
    eventFrame('messageStop', { stopReason: 'end_turn' }),
    eventFrame('metadata', {
      usage: { inputTokens: 3, outputTokens: 5, totalTokens: 8 },
      metrics: { latencyMs: 1 },
    }),
  ]);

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
    answer: async ({ url }) => {
      if (url.startsWith(BEDROCK))
        return {
          status: 200,
          headers: [['content-type', 'application/vnd.amazon.eventstream']],
          body: said('Noted.'),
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

test('on a pull request’s preview, the dream check seals its key, asks the cone, counts the call and says how the dreams of both knowledge bases ended', {
  skip: !previewed,
  timeout: 40 * 60 * 1000,
}, async () => {
  const { seen, problems, dreams, files } = await checked({ kind: 'long', intercepted: scripted });
  const why = JSON.stringify([seen, problems]);
  assert.ok(seen.calls >= 1 && seen.bytes > 0, why);
  assert.ok(seen.cut === 0 && seen.unread <= 1, why);
  assert.deepEqual(files, ['home.json', 'laptop.json', 'memory-dreams.txt', 'report.json']);
  assert.deepEqual(
    dreams.map(({ root, state, excused, changed, lost }) => [root, state, excused, changed, lost]),
    [
      ['/home/cone/notes', 'failed', true, 0, 0],
      ['/mnt/laptop/notes', 'failed', true, 0, 0],
      ['/mnt/laptop/notes', 'failed', false, 0, 0],
      ['/home/cone/notes', 'failed', false, 0, 0],
    ]
  );
  assert.match(problems.join('\n'), /the dream over \/home\/cone\/notes is failed: bios refuses /);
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
