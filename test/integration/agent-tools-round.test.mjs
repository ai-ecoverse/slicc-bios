import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { download } from '../../node_modules/@ai-ecoverse/slicc-shared-web/harness/cdn.mjs';
import { CAP } from '../../src/seed/tools.js';
import { agentUp, connectAccount, ready, toolsSettled } from './bios.mjs';
import { launch } from './chrome.mjs';
import { eventFrame, fakeLlm } from './fake-llm.mjs';

const KEY = 'dummy-bedrock-key-0000';
const BEDROCK = 'https://bedrock-runtime.us-west-2.amazonaws.com/';
const REGISTRY = 'https://registry.npmjs.org/';
const HELD = /\/@ai-ecoverse\/wasm-less\/-\/wasm-less-[^/]+\.tgz$/;
const LIST_PATH = 'IFS=:; for d in $PATH; do [ -d "$d" ] && ls -1 "$d"; done';
const ROUND_TWO = ['apropos', 'less', 'playwright-cli', 'upskill'];

const usage = eventFrame('metadata', {
  usage: { inputTokens: 12, outputTokens: 5, totalTokens: 17 },
  metrics: { latencyMs: 1 },
});
const said = (text) =>
  Buffer.concat([
    eventFrame('messageStart', { role: 'assistant' }),
    eventFrame('contentBlockDelta', { contentBlockIndex: 0, delta: { text } }),
    eventFrame('contentBlockStop', { contentBlockIndex: 0 }),
    eventFrame('messageStop', { stopReason: 'end_turn' }),
    usage,
  ]);
const bashCall = (toolUseId, command) =>
  Buffer.concat([
    eventFrame('messageStart', { role: 'assistant' }),
    eventFrame('contentBlockStart', {
      contentBlockIndex: 0,
      start: { toolUse: { toolUseId, name: 'bash' } },
    }),
    eventFrame('contentBlockDelta', {
      contentBlockIndex: 0,
      delta: { toolUse: { input: JSON.stringify({ command }) } },
    }),
    eventFrame('contentBlockStop', { contentBlockIndex: 0 }),
    eventFrame('messageStop', { stopReason: 'tool_use' }),
    usage,
  ]);

const toolResults = [];
const prompts = [];
function scripted(raw) {
  let sent;
  try {
    sent = JSON.parse(raw.toString());
  } catch {
    return said('Hello.');
  }
  if (!sent.toolConfig?.tools?.some((tool) => tool.toolSpec?.name === 'bash'))
    return said('Hello.');
  prompts.push((sent.system ?? []).map((part) => part.text ?? '').join('\n'));
  const last = sent.messages?.at(-1);
  const result = last?.content?.find((part) => part.toolResult)?.toolResult;
  if (result) {
    toolResults.push({
      status: result.status,
      text: result.content.map((part) => part.text ?? '').join(''),
    });
    return said('Ran it.');
  }
  const command = (last?.content ?? [])
    .map((part) => part.text ?? '')
    .join('')
    .match(/RUN: ([^\n]+)/)?.[1];
  return command ? bashCall(`run-${toolResults.length + 1}`, command) : said('Hello.');
}

let release;
const released = new Promise((resolve) => {
  release = resolve;
});
const held = [];

const chrome = await launch({ intercept: [], agent: true, timeout: 60000 });
const llm = await fakeLlm(chrome.cdp, {
  hosts: [BEDROCK, REGISTRY],
  answer: async (request, raw) => {
    if (request.url.startsWith(REGISTRY)) {
      if (HELD.test(request.url)) {
        held.push(request.url);
        await released;
      }
      const type = request.url.endsWith('.tgz') ? 'application/octet-stream' : 'application/json';
      return { status: 200, headers: [['content-type', type]], body: await download(request.url) };
    }
    return {
      status: 200,
      headers: [['content-type', 'application/vnd.amazon.eventstream']],
      body: scripted(raw),
    };
  },
});
after(async () => {
  release();
  await llm.close();
  await chrome.close();
});

const helpers = () => {
  window.deep = (root, selector) => {
    const found = root.querySelector(selector);
    if (found) return found;
    for (const element of root.querySelectorAll('*')) {
      const inner = element.shadowRoot && window.deep(element.shadowRoot, selector);
      if (inner) return inner;
    }
    return null;
  };
  window.chatView = () => {
    const dock = document.querySelector('slicc-app').dock;
    const id = dock.api.panels.map((panel) => panel.id).find((panel) => panel.startsWith('chat:'));
    return id ? dock.content(id) : null;
  };
};

async function until(check, what, ms, seen) {
  const deadline = Date.now() + ms;
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`no ${what} within ${ms} ms: saw ${await seen()}`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

async function agentRun(page, command) {
  const before = toolResults.length;
  await page.evaluate(() => window.deep(window.chatView().shadowRoot, 'textarea').focus());
  await page.insert(`RUN: ${command}`);
  await page.enter();
  await until(
    () => toolResults.length > before,
    `tool result for ${command}`,
    120000,
    () => `${toolResults.length} tool results and ${prompts.length} bash-enabled turns`
  );
  await page.until(() => {
    const { agent } = document.querySelector('slicc-app').model;
    return !agent.busy(agent.active());
  });
  return toolResults[before];
}

const toolsState = (page) =>
  page.evaluate(() => ({
    tools: document.documentElement.dataset.tools,
    less: document
      .querySelector('slicc-app')
      .model.updates.packages()
      .find((row) => row.id === 'tools:less')?.state,
  }));

test('a fresh profile’s agent starts once the first eight tools are in: while less still downloads, the agent’s PATH lists the other tools’ placeholders, its prompt names upskill, and less says SLICC is still installing it with exit 127; once the tools land, less runs', {
  timeout: 30 * 60 * 1000,
}, async (t) => {
  const page = await chrome.page(t);
  await page.init(helpers);
  await page.goto('/');
  await ready(page, undefined, { tools: false });
  await agentUp(page, { budget: CAP - 30 * 1000 });
  await until(
    () => held.length > 0,
    'request for the held less tarball from the second tools round',
    120000,
    async () => JSON.stringify(await toolsState(page))
  );
  assert.deepEqual(await toolsState(page), { tools: 'installing', less: 'installing' });

  await connectAccount(page, 'amazon-bedrock', KEY);
  await page.until(() =>
    document.querySelector('slicc-app').dock.api.panels.some((panel) => panel.id === 'chat:cone')
  );
  await page.evaluate(() => document.querySelector('slicc-app').show('chat'));
  await page.until(
    () => !!window.chatView() && !!window.deep(window.chatView().shadowRoot, 'textarea')
  );

  const listed = await agentRun(page, `${LIST_PATH} | grep -xE '${ROUND_TWO.join('|')}' | sort -u`);
  assert.deepEqual(listed.text.trim().split('\n'), ROUND_TWO, JSON.stringify(listed));
  assert.match(prompts.at(-1), /upskill/, 'the agent’s system prompt names upskill');
  const early = await agentRun(page, 'less --version; echo "rc=$?"');
  assert.match(
    early.text,
    /^less: SLICC is still installing it; Install \/ Update shows its progress$/m,
    JSON.stringify(early)
  );
  assert.match(early.text, /^rc=127$/m, JSON.stringify(early));
  assert.deepEqual(await toolsState(page), { tools: 'installing', less: 'installing' });

  release();
  await toolsSettled(page);
  assert.deepEqual(await toolsState(page), { tools: 'settled', less: 'installed' });
  const late = await agentRun(page, 'less --version | head -1; command -v less');
  assert.match(late.text, /^less \d/m, JSON.stringify(late));
  assert.doesNotMatch(late.text, /still installing/, JSON.stringify(late));
});
