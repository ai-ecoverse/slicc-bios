import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { after } from 'node:test';
import { download } from '../../node_modules/@ai-ecoverse/slicc-shared-web/harness/cdn.mjs';
import { agentUp, connectAccount, listsAccount, ready } from './bios.mjs';
import { launch } from './chrome.mjs';
import { eventFrame, fakeLlm } from './fake-llm.mjs';

const KEY = 'dummy-bedrock-key-0000';
const BEDROCK = 'https://bedrock-runtime.us-west-2.amazonaws.com/';
const NPM = 'https://registry.npmjs.org/';
export const FILED = 'Filed what the cone learned.';
export const COPIES = '/var/lib/slicc/agent/dreams';

export const keyOf = (root) => createHash('sha256').update(root).digest('hex').slice(0, 10);

const reply = (blocks, stopReason) =>
  Buffer.concat([
    eventFrame('messageStart', { role: 'assistant' }),
    ...blocks,
    eventFrame('contentBlockStop', { contentBlockIndex: 0 }),
    eventFrame('messageStop', { stopReason }),
    eventFrame('metadata', {
      usage: { inputTokens: 3, outputTokens: 5, totalTokens: 8 },
      metrics: { latencyMs: 1 },
    }),
  ]);

const says = (text) =>
  reply([eventFrame('contentBlockDelta', { contentBlockIndex: 0, delta: { text } })], 'end_turn');

const uses = (toolUseId, { name, input }) =>
  reply(
    [
      eventFrame('contentBlockStart', {
        contentBlockIndex: 0,
        start: { toolUse: { toolUseId, name } },
      }),
      eventFrame('contentBlockDelta', {
        contentBlockIndex: 0,
        delta: { toolUse: { input: JSON.stringify(input) } },
      }),
    ],
    'tool_use'
  );

export const bash = (command) => ({ name: 'bash', input: { command } });

const dreams = new Map();
let made = 0;

export function willDream(root, ...calls) {
  const dream = { id: `dream-${++made}`, calls, results: [] };
  dreams.set(root, dream);
  return dream.results;
}

async function answer(body) {
  const { messages = [] } = JSON.parse(body.toString());
  const content = messages.at(-1)?.content ?? [];
  const result = content.find((item) => item.toolResult)?.toolResult;
  const said = content.map((item) => item.text ?? '').join(' ');
  for (const [root, { id, calls, results }] of dreams) {
    const asked = result?.toolUseId.startsWith(`${id}-`);
    if (!asked && (result || !said.includes(`is a copy of ${root},`))) continue;
    if (asked) results.push(result.content.map((item) => item.text ?? '').join(''));
    const at = results.length;
    await calls[at]?.first?.();
    return at < calls.length ? uses(`${id}-${at}`, calls[at]) : says(FILED);
  }
  return says('Done.');
}

export const chrome = await launch({
  tools: false,
  agent: true,
  intercept: [],
  timeout: 60000,
});

const llm = await fakeLlm(chrome.cdp, {
  hosts: [BEDROCK, NPM],
  answer: async (request, body) => {
    if (!request.url.startsWith(NPM))
      return {
        status: 200,
        headers: [['content-type', 'application/vnd.amazon.eventstream']],
        body: await answer(body),
      };
    const type = request.url.endsWith('.tgz') ? 'application/octet-stream' : 'application/json';
    return { status: 200, headers: [['content-type', type]], body: await download(request.url) };
  },
});

after(async () => {
  await llm.close();
  await chrome.close();
});

const helpers = () => {
  globalThis.sliccKernelDebug = true;
  globalThis.Worker = class extends globalThis.Worker {
    constructor(url, options) {
      super(url, options);
      this.agent = options?.name === 'slicc-agent';
    }
    postMessage(message, transfer) {
      if (!this.agent || !message?.kernel || !sessionStorage.getItem('hold-agent'))
        return super.postMessage(message, transfer);
      window.heldAgents = (window.heldAgents ?? 0) + 1;
      window.startAgent = () => {
        sessionStorage.removeItem('hold-agent');
        super.postMessage(message, transfer);
      };
    }
  };
  window.sh = async (command, user) => {
    const client = await globalThis.sliccKernelClient();
    try {
      const tag = JSON.stringify({ kind: 'user', where: 'terminal:1' });
      const options = { cwd: '/', tag, ...(user ? { user } : {}) };
      const { status, stdout, stderr } = await client.run(['bash', '-c', command], options);
      return { status, stdout, stderr };
    } finally {
      await client.close();
    }
  };
};

export async function sh(page, command, user) {
  const ran = await page.evaluate((...asked) => window.sh(...asked), command, user ?? null);
  assert.equal(ran.status, 0, `${command}: ${ran.stderr}`);
  return ran.stdout;
}

export async function dreamer(t) {
  const page = await chrome.page(t);
  await page.init(helpers);
  await page.goto('/');
  await ready(page);
  await page.until(() => typeof globalThis.sliccKernelClient === 'function');
  await agentUp(page);
  await listsAccount(page, 'amazon-bedrock');
  await connectAccount(page, 'amazon-bedrock', KEY);
  return page;
}

export async function dream(page, root, commands = []) {
  const settings = {
    memory: { extract: false },
    compaction: { idleMinutes: 0 },
    dream: { idleMinutes: 0, memory: false, bundles: [root], allow: { commands } },
  };
  await sh(
    page,
    `mkdir -p /etc/slicc/agent && printf '%s' '${JSON.stringify(settings)}' > /etc/slicc/agent/settings.json`
  );
  const queued = await sh(page, 'cd /home/cone && memory dream', 'cone');
  assert.ok(queued.includes(`queued a knowledge-base dream into ${root} `), queued);
}

export async function ended(page, root, ms = 5 * 60 * 1000) {
  const line = await page
    .within(
      ms,
      async (root) => {
        const { stdout } = await window.sh('cd /home/cone && memory dreams', 'cone');
        const lines = stdout.split('\n').filter((line) => line.includes(`\tkb ${root}\t`));
        return !lines.some((line) => /^(queued|running)\t/.test(line)) && lines[0];
      },
      root
    )
    .catch(async (error) => {
      const listed = await sh(page, 'cd /home/cone && memory dreams', 'cone').catch(String);
      throw new Error(
        `the dream over ${root} didn't end: ${error.message}\nmemory dreams: ${listed}`
      );
    });
  const [state, , , , note] = line.split('\t');
  return { state, note };
}
