import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { after } from 'node:test';
import { download } from '../../node_modules/@ai-ecoverse/slicc-shared-web/harness/cdn.mjs';
import { launch } from './chrome.mjs';
import { CLI, cliEnv } from './cli.mjs';
import { startHub } from './fake-hub.mjs';
import { eventFrame, fakeLlm } from './fake-llm.mjs';

export const cli = CLI;

export const BEDROCK = 'https://bedrock-runtime.us-west-2.amazonaws.com/';

export const ANSWER = 'INVENTORY-ANSWER-SENTINEL-4Z';

const stream = Buffer.concat([
  eventFrame('messageStart', { role: 'assistant' }),
  eventFrame('contentBlockDelta', { contentBlockIndex: 0, delta: { text: ANSWER } }),
  eventFrame('contentBlockStop', { contentBlockIndex: 0 }),
  eventFrame('messageStop', { stopReason: 'end_turn' }),
  eventFrame('metadata', {
    usage: { inputTokens: 3, outputTokens: 5, totalTokens: 8 },
    metrics: { latencyMs: 1 },
  }),
]);

export const chrome = await launch({ tools: false, intercept: [], agent: true, timeout: 60000 });

const llm = await fakeLlm(chrome.cdp, {
  hosts: [BEDROCK, 'https://registry.npmjs.org/'],
  answer: async (request) => {
    if (request.url.startsWith('https://registry.npmjs.org/')) {
      const type = request.url.endsWith('.tgz') ? 'application/octet-stream' : 'application/json';
      return {
        status: 200,
        headers: [['content-type', type]],
        body: await download(request.url),
      };
    }
    if (!request.url.startsWith(BEDROCK))
      return { status: 404, headers: [], body: Buffer.alloc(0) };
    await new Promise((resolve) => setTimeout(resolve, 1500));
    return {
      status: 200,
      headers: [['content-type', 'application/vnd.amazon.eventstream']],
      body: stream,
    };
  },
});

export const hub = await startHub();

after(async () => {
  hub.close();
  await llm.close();
  await chrome.close();
});

export const AGENT_KEYS = [
  'id',
  'kind',
  'parent',
  'status',
  'queued',
  'provider',
  'model',
  'since',
];

export const SNAPSHOT_KEYS = [
  'schema',
  'event',
  'v',
  'instance',
  'seq',
  'changedAt',
  'reportedAt',
  'counts',
  'agents',
  'receivedAt',
];

export const STATUSES = ['running', 'queued', 'waiting', 'error', 'idle'];

export function slicc(page, args, env = cliEnv()) {
  const node = spawn(cli, args, { stdio: ['pipe', 'pipe', 'pipe'], env });
  const events = [];
  const lines = [];
  const stderr = [];
  node.stderr.on('data', (chunk) => stderr.push(chunk.toString()));
  createInterface({ input: node.stdout }).on('line', (line) => {
    const message = JSON.parse(line);
    if (message.nonce) {
      page?.evaluate((line) => globalThis.sliccLinkReceive(line), line).catch(() => {});
      return;
    }
    lines.push(line);
    events.push(message);
  });
  const exited = new Promise((resolve) => node.on('exit', (code) => resolve(code)));
  return { node, events, lines, stderr, exited };
}
