import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { admitted, buildOf, servedCommit } from './dream-check/address.mjs';
import { ANSWER, BROKEN, LIMITS, MODEL, meter, unseen } from './dream-check/meter.mjs';
import {
  compared,
  misplaced,
  notes,
  placed,
  restoring,
  SAID,
  savedFolders,
} from './dream-check/notes.mjs';
import { alarm, publish, REPLACE, removed, summary } from './dream-check/report.mjs';
import { secret } from './dream-check/secret.mjs';

const KEY = 'made-up-key+0123456789/abcdefghij=';
const BASE = 'a'.repeat(40);
const HEAD = 'b'.repeat(40);
const BUILD = 'c'.repeat(40);
const PREVIEW = 'https://bb-a-branch.sliccy.ai/';
const URL_OF = (model) =>
  `https://bedrock-runtime.us-west-2.amazonaws.com/model/${model}/converse-stream`;

test('the dream check starts only by hand, from main and once, and only the step that runs dreams gets the Bedrock key', () => {
  const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');
  const flow = read('.github/workflows/dream-check.yml');
  const [head, body] = flow.split('\njobs:\n');
  assert.match(head, /\non:\n {2}workflow_dispatch:\n {4}inputs:\n/);
  assert.deepEqual(head.match(/^ {2}[a-z_]+:$/gm), ['  workflow_dispatch:']);
  assert.match(head, /\npermissions:\n {2}contents: read\n\n/);
  assert.match(head, /\n {2}cancel-in-progress: false\n/);
  assert.deepEqual(body.match(/^ {2}[a-z-]+:$/gm), ['  dream-check:']);
  assert.match(
    body,
    /\n {4}if: github\.ref == 'refs\/heads\/main' && github\.run_attempt == 1\n {4}runs-on: ubuntu-latest\n {4}timeout-minutes: 60\n {4}permissions:\n {6}contents: read\n {6}pull-requests: read\n/
  );
  assert.doesNotMatch(flow, /write|continue-on-error|environment:|id-token/);
  const steps = body.split(/\n {6}- /).slice(1);
  const named = (text) => steps.findIndex((step) => step.includes(text));
  assert.deepEqual(
    steps.filter((step) => step.includes('AWS_BEARER_TOKEN_BEDROCK')),
    [steps[named('run.mjs')]]
  );
  assert.equal(flow.match(/secrets\./g).length, 2);
  assert.ok(
    named('address.mjs') < named('run.mjs'),
    'the address is checked before the key is used'
  );
  assert.match(steps[named('clean.mjs')], /if: always\(\)/);
  assert.match(steps[named('upload-artifact')], /path: dream-check-report\/\n/);
  const node = /node-version: (.+)\n/;
  assert.equal(node.exec(flow)[1], node.exec(read('.github/workflows/ci.yml'))[1]);
  for (const line of flow.split('\n')) {
    assert.doesNotMatch(line, /^\s*#|^\s+(?:- )?run:.*\$\{\{/);
    const used = line.match(/^\s+(?:- )?uses:\s+(\S+)\s*$/);
    if (used) assert.match(used[1], /^[^@]+@[0-9a-f]{40}$/);
  }
});

const github = ({ pulls = [], merge = {}, release = BUILD } = {}) => ({
  api: async (path) => {
    if (path === 'releases/latest') return { tag_name: 'v1.2.3' };
    if (path === 'commits/v1.2.3') return { sha: release };
    if (path.startsWith('pulls?')) return path.endsWith('page=1') ? pulls : [];
    assert.equal(path, `commits/${BUILD}`);
    return {
      parents: [{ sha: BASE }, { sha: HEAD }],
      committer: { login: 'web-flow' },
      commit: { verification: { verified: true } },
      ...merge,
    };
  },
  served: async () => BUILD,
});
const pull = (fields = {}) => ({
  number: 7,
  head: { ref: 'bb/a-branch', sha: HEAD, repo: { full_name: 'ai-ecoverse/slicc-bios' }, ...fields },
});

test('the dream check opens only a live address at the newest release, or the preview of one open pull request at its head', async () => {
  for (const address of ['https://seven.sliccy.ai/', 'https://www.sliccy.ai/7/']) {
    assert.equal(await admitted(address, github()), BUILD);
    await assert.rejects(admitted(address, github({ release: HEAD })), /serves c+, not v1\.2\.3/);
  }
  assert.equal(await admitted(PREVIEW, github({ pulls: [pull()] })), BUILD);
  const fork = pull({ repo: { full_name: 'someone/slicc-bios' } });
  for (const [pulls, merge] of [
    [[], {}],
    [[fork], {}],
    [[pull({ sha: BASE })], {}],
    [[pull()], { parents: [{ sha: HEAD }] }],
    [[pull()], { parents: [{ sha: HEAD }, { sha: BASE }] }],
    [[pull()], { committer: { login: 'someone' } }],
    [[pull()], { commit: { verification: { verified: false } } }],
  ])
    await assert.rejects(
      admitted(PREVIEW, github({ pulls, merge })),
      /serves c+, which isn't an open pull request at its head$/
    );
  for (const address of [
    'https://example.test/',
    'https://vault.sliccy.ai/',
    'http://bb-a-branch.sliccy.ai/',
    'https://bb-a-branch.sliccy.ai.example.test/',
    'https://seven.sliccy.ai/os/',
  ])
    await assert.rejects(admitted(address, github()), /neither a live address nor/, address);
});

test('the dream check reads the served commit from os-release', async () => {
  assert.equal(buildOf(`NAME=SLICC\nBUILD_ID=${BUILD}\nHOME_URL=x\n`), BUILD);
  const asked = [];
  const answer =
    (text, ok = true) =>
    async (url) => {
      asked.push(url.href);
      return { ok, text: async () => text };
    };
  assert.equal(
    await servedCommit('https://www.sliccy.ai/7/', answer(`BUILD_ID=${BUILD}\n`)),
    BUILD
  );
  assert.deepEqual(asked, ['https://www.sliccy.ai/7/seed/os-release']);
  for (const fetcher of [answer('NAME=SLICC\n'), answer(`BUILD_ID=${BUILD}\n`, false)])
    await assert.rejects(servedCommit(PREVIEW, fetcher), /doesn't say which commit/);
});

test('the dream check finds its key in a text, whole, in part or encoded, and takes it out', () => {
  const { holds, clean } = secret(KEY);
  const bytes = Buffer.from(KEY);
  for (const text of [
    KEY,
    KEY.slice(5, 27),
    encodeURIComponent(KEY),
    bytes.toString('hex'),
    ...['', '{', 'k='].map((before) => Buffer.from(`${before}${KEY}, and more`).toString('base64')),
    Buffer.from(`Bearer ${KEY}`).toString('base64url'),
  ]) {
    assert.equal(holds(`before ${text} after`), true, text);
    assert.equal(holds(clean(`before ${text} after`)), false, text);
  }
  assert.equal(clean(`a ${KEY} b ${KEY} c`), 'a [key] b [key] c');
  assert.equal(holds('nothing of it, not even made-up-key'), false);
  assert.equal(clean('nothing of it'), 'nothing of it');
  for (const none of [undefined, '', 'short']) assert.throws(() => secret(none), /there is no key/);
});

test('a dream check whose key is in a file keeps nothing and says that the key has to be replaced', async () => {
  const dir = join(mkdtempSync(join(tmpdir(), 'dream-check-')), 'report');
  const guard = secret(KEY);
  assert.deepEqual(publish({ 'a.txt': 'a', 'b.txt': `b ${KEY}` }, guard, dir), ['b.txt']);
  assert.equal(existsSync(dir), false);
  assert.deepEqual(publish({ 'a.txt': 'a' }, guard, dir), []);
  assert.deepEqual(readdirSync(dir), ['a.txt']);
  assert.equal(await removed(dir, async () => {}), false);
  assert.equal(await removed(dir), true);

  const facts = {
    address: PREVIEW,
    commit: BUILD,
    kind: 'short',
    model: MODEL,
    seen: { ...unseen(), calls: 3, bytes: 9 },
    limits: LIMITS.short,
    dreams: [],
    problems: [],
  };
  assert.doesNotMatch(summary({ ...facts, keyTrouble: [] }), new RegExp(REPLACE));
  assert.match(summary({ ...facts, keyTrouble: [] }), /: passed\n/);
  assert.doesNotMatch(summary({ ...facts, keyTrouble: [] }), /cut off/);
  const tokens = { input: 5, cacheRead: 40, cacheWrite: 7, output: 9 };
  assert.match(
    summary({ ...facts, seen: { ...facts.seen, counted: 2, tokens }, keyTrouble: [] }),
    /\nTokens of 2 of 3 answers: 5 input, 40 read from the cache, 7 written to it, 9 output\.\n/
  );
  const cut = summary({ ...facts, seen: { ...facts.seen, cut: 1, unread: 2 }, keyTrouble: [] });
  assert.match(cut, /\n\*\*1 answer of the model reached the check's limit of 10000 tokens/);
  assert.match(cut, /\nWhether the limit cut off 2 answers is unknown\.\n/);
  const said = summary({ ...facts, keyTrouble: ['It was in a file.'] });
  assert.ok(said.startsWith(alarm(['It was in a file.'])), said);
  assert.match(said, new RegExp(`^## ${REPLACE}\n[^]*: failed\n`));
});

function browser() {
  const sent = [];
  const bodies = [];
  const answers = new Map();
  let hear;
  return {
    sent,
    bodies,
    ended: (requestId, answer) => {
      answers.set(requestId, answer);
      hear({ method: 'Network.loadingFinished', params: { requestId }, sessionId: 'worker' });
    },
    cdp: {
      on: (listener) => {
        hear = listener;
      },
      send: async (method, params) => {
        if (method === 'Network.getResponseBody') {
          const body = answers.get(params.requestId);
          if (body === null) throw new Error('No data found');
          return { body: Buffer.from(body).toString('base64'), base64Encoded: true };
        }
        sent.push([method.replace('Fetch.', ''), params.requestId ?? null]);
        if (params.postData) bodies.push(JSON.parse(Buffer.from(params.postData, 'base64')));
        if (method === 'Network.getRequestPostData') throw new Error('no body');
      },
    },
    async paused(requestId, { body = '{}', model = MODEL, request = {}, ...params } = {}) {
      const asked = { method: 'POST', url: URL_OF(model), hasPostData: true };
      const entries =
        body === null ? {} : { postDataEntries: [{ bytes: Buffer.from(body).toString('base64') }] };
      const whole = { requestId, request: { ...asked, ...entries, ...request }, ...params };
      hear({ method: 'Fetch.requestPaused', params: whole });
      await new Promise((resolve) => setImmediate(resolve));
    },
  };
}

async function metered(limits = { calls: 2, bytes: 10 }) {
  const { sent, bodies, cdp, paused, ended } = browser();
  const { seen, read, stopped } = await meter(cdp, { limits });
  assert.equal(sent.shift()[0], 'enable');
  return {
    sent,
    bodies,
    seen,
    read,
    paused,
    ended,
    why: () => stopped.then(assert.fail, ({ message }) => message),
  };
}

test('the dream check counts model calls and their size, and blocks every request after a limit', async () => {
  const calls = await metered();
  for (const id of ['1', '2', '3', '4']) await calls.paused(id);
  await calls.paused('5', { request: { method: 'OPTIONS' } });
  assert.deepEqual(calls.sent, [
    ['continueRequest', '1'],
    ['continueRequest', '2'],
    ['failRequest', '3'],
    ['failRequest', '4'],
    ['continueRequest', '5'],
  ]);
  assert.deepEqual([calls.seen.calls, calls.seen.bytes], [2, 4]);
  assert.equal(await calls.why(), 'the limit of 2 model calls');

  for (const [asked, why] of [
    [{ body: '"eleven ch"' }, 'the limit of 10 bytes of requests'],
    [{ body: 'no json' }, "a request isn't JSON"],
    [{ body: null }, 'the size of a request is unknown'],
    [{ model: 'another' }, `a request asked for the model another, not ${MODEL}`],
  ]) {
    const { sent, seen, paused, why: said } = await metered();
    await paused('1', asked);
    assert.deepEqual(sent.at(-1), ['failRequest', '1'], why);
    assert.deepEqual([await said(), seen.calls], [why, 0]);
  }
});

test('the dream check lets no answer get longer than its limit', async () => {
  const { bodies, paused, seen } = await metered({ calls: 9, bytes: 1000 });
  const asked = [
    { inferenceConfig: { maxTokens: 128_000, temperature: 1 }, messages: ['an ä'] },
    { inferenceConfig: { maxTokens: 2000 } },
    { messages: [] },
  ];
  for (const [id, body] of asked.entries())
    await paused(String(id), { body: JSON.stringify(body) });
  assert.deepEqual(bodies, [
    { inferenceConfig: { maxTokens: ANSWER, temperature: 1 }, messages: ['an ä'] },
    { inferenceConfig: { maxTokens: 2000 } },
    { messages: [], inferenceConfig: { maxTokens: ANSWER } },
  ]);
  assert.equal(seen.calls, 3);
});

test('the dream check counts the answers that its limit cut off', async () => {
  const { paused, ended, read, seen } = await metered({ calls: 6, bytes: 1000 });
  const end = (reason) => `\0\u0001{"p":"ab","stopReason":"${reason}"}\0`;
  const answers = [end('end_turn'), end('max_tokens'), end('tool_use'), end('max_tokens'), null];
  for (const [at, answer] of answers.entries()) {
    await paused(`fetch-${at}`, { networkId: `net-${at}` });
    ended(`net-${at}`, answer);
    ended(`net-${at}`, answer);
  }
  await paused('open', { networkId: 'never ends' });
  await paused('too many', { networkId: 'blocked' });
  ended('blocked', end('max_tokens'));
  ended('somebody else’s', end('max_tokens'));
  await read();
  assert.deepEqual([seen.cut, seen.unread], [2, 2]);
});

test('the dream check adds up the tokens that Bedrock names at the end of each answer', async () => {
  const { paused, ended, read, seen } = await metered({ calls: 6, bytes: 1000 });
  const text = '\0{"delta":{"text":"\\"usage\\":{\\"inputTokens\\":999}"}}\0';
  const usage = (tokens) =>
    `${text}{"metrics":{"latencyMs":3},"usage":${JSON.stringify(tokens)}}\0`;
  const cached = { cacheReadInputTokens: 300, cacheWriteInputTokens: 20 };
  const answers = [
    usage({ inputTokens: 10, outputTokens: 4, totalTokens: 334, ...cached }),
    usage({ inputTokens: 1, outputTokens: 2, totalTokens: 3 }),
    text,
    null,
  ];
  for (const [at, answer] of answers.entries()) {
    await paused(`fetch-${at}`, { networkId: `net-${at}` });
    ended(`net-${at}`, answer);
  }
  await read();
  assert.deepEqual(seen.tokens, { input: 11, cacheRead: 300, cacheWrite: 20, output: 6 });
  assert.deepEqual([seen.calls, seen.counted, seen.unread], [4, 2, 1]);
});

test('the dream check stops when Bedrock refuses a call, and after five busy or broken answers', async () => {
  const { sent, seen, paused, why } = await metered();
  await paused('1', { responseStatusCode: 200 });
  await paused('2', { responseStatusCode: 429 });
  await paused('3');
  await paused('4', { responseStatusCode: 403 });
  await paused('5');
  assert.deepEqual(
    sent.map(([method]) => method),
    [...Array(4).fill('continueRequest'), 'failRequest']
  );
  const statuses = { 200: 1, 403: 1, 429: 1 };
  assert.deepEqual(seen, { ...unseen(), calls: 1, bytes: 2, statuses });
  assert.equal(await why(), 'Bedrock answered 403');

  const busy = await metered();
  const answers = [{ responseStatusCode: 429 }, { responseErrorReason: 'Failed' }];
  await busy.paused('0', { responseErrorReason: 'Aborted' });
  for (let id = 1; id < BROKEN; id += 1) await busy.paused(`${id}`, answers[id % 2]);
  await busy.paused('call');
  await busy.paused('last', { responseStatusCode: 503 });
  await busy.paused('blocked');
  assert.deepEqual(busy.sent.slice(-3), [
    ['continueRequest', 'call'],
    ['continueRequest', 'last'],
    ['failRequest', 'blocked'],
  ]);
  assert.equal(await busy.why(), '5 busy or broken answers, the last one 503');
});

test('the dream check compares notes line by line with the folder and the saved originals', () => {
  const before = { 'a.md': 'one\ntwo\n', 'b.md': 'three\n', 'c.md': 'four\n' };
  const after = { 'a.md': 'one\n', 'd.md': 'three\nnew\n', '.hidden/a.md': 'two\n' };
  assert.deepEqual(
    compared({ before, after, saved: { 'a.md': 'one\ntwo\n', 'b.md': 'three\n' } }),
    {
      changed: ['a.md', 'b.md', 'c.md'],
      added: ['d.md'],
      unsaved: ['c.md'],
      lost: ['four'],
      onlySaved: 1,
    }
  );
  const root = '/home/cone/notes';
  const dir = '/var/lib/slicc/agent/dreams/0123456789-saved-1';
  const listing = [
    `done\tcone\tkb ${root}\t2026-12-23T00:00:00.000Z\tFiled.`,
    `saved\tkb ${root}\t2026-12-23T00:00:00.000Z\t${dir}`,
    'saved\tkb /srv/other\t2026-12-23T00:00:00.000Z\t/elsewhere',
    "Each has the old files. To get one back, run this in the cone's terminal: saved='<saved folder>' kb='<knowledge base>' file='<file>'; sudo cat -- \"$saved/files/$file\" > \"$kb/$file\"",
    'They stay for 30 days.',
  ].join('\n');
  assert.deepEqual(savedFolders(listing, root), [dir]);
  const command = restoring(listing, { dir, root, path: 'a.md' });
  assert.equal(
    command,
    `saved='${dir}' kb='${root}' file='a.md'; sudo cat -- "$saved/files/$file" > "$kb/$file"`
  );
  assert.equal(restoring('no dreams yet', { dir, root, path: 'a.md' }), null);
  for (const theme of ['garden', 'harbour']) {
    const made = notes(theme);
    assert.equal(Object.keys(made).length, 40);
    assert.equal(Object.keys(notes(theme, 500)).length, 540);
    assert.deepEqual(compared({ before: made, after: made, saved: {} }).changed, []);
  }
});

test('the dream check says where each thing it told the cone was filed, and which of them are in the wrong place', () => {
  const [tomato, hedda, petrel, ivar, sister] = SAID.map(({ text }) => text);
  const before = notes('garden', 40);
  const nothing = placed({ before, after: before });
  assert.deepEqual(
    nothing.map(({ paths }) => paths),
    [[], [], [], [], []]
  );
  assert.deepEqual(misplaced('/notes', 'garden', nothing), [
    `/notes: not filed: ${tomato}`,
    `/notes: not filed: ${hedda}`,
  ]);

  const after = {
    ...before,
    'plants/tomato.md': `${before['plants/tomato.md']}- It is in the glasshouse now.\n`,
    'log.md': '- Hedda answers until ten.\n- Petrel is at the winter berth.\n- Off to Lisbon.\n',
  };
  const found = placed({ before, after });
  assert.deepEqual(
    found.map(({ text, paths }) => [text, paths]),
    [
      [tomato, ['plants/tomato.md']],
      [hedda, ['log.md']],
      [petrel, ['log.md']],
      [ivar, []],
      [sister, ['log.md']],
    ]
  );
  assert.deepEqual(misplaced('/notes', 'garden', found), [
    `/notes: not filed: ${hedda}`,
    `/notes: in log.md, but about the harbour: ${petrel}`,
  ]);
  const told = found.map((fact) => ({ root: '/notes', ...fact }));
  const said = summary({
    address: PREVIEW,
    commit: BUILD,
    kind: 'long',
    model: MODEL,
    seen: unseen(),
    limits: LIMITS.long,
    dreams: [],
    told,
    problems: [],
    keyTrouble: [],
  });
  assert.ok(said.includes(`\n| ${tomato} | /notes | plants/tomato.md |\n`), said);
  assert.ok(said.includes(`\n| ${ivar} | /notes | nowhere |\n`), said);
});

test('the last step deletes the folder of the dream check with the browser’s profile', () => {
  const temp = mkdtempSync(join(tmpdir(), 'dream-check-'));
  mkdirSync(join(temp, 'dream-check/profile'), { recursive: true });
  writeFileSync(join(temp, 'dream-check/profile/left'), 'x');
  const script = fileURLToPath(new URL('./dream-check/clean.mjs', import.meta.url));
  const said = execFileSync(process.execPath, [script], {
    encoding: 'utf8',
    env: { ...process.env, RUNNER_TEMP: temp },
  });
  assert.equal(said, 'The browser’s profile is gone.\n');
  assert.deepEqual(readdirSync(temp), []);
  assert.equal(alarm([]), '');
});
