import assert from 'node:assert/strict';
import { after } from 'node:test';
import { download } from '../../node_modules/@ai-ecoverse/slicc-shared-web/harness/cdn.mjs';
import { launch } from './chrome.mjs';
import { judgeAnswers } from './fake-judge.mjs';
import { eventFrame, fakeLlm } from './fake-llm.mjs';

export const KEY = 'dummy-bedrock-key-0000';

const BEDROCK = 'https://bedrock-runtime.us-west-2.amazonaws.com/';

const ADOBE = 'https://presto.aem.new/';

export const ADOBE_TOKEN = 'dummy-adobe-token-0000';

const adobe = {
  config: { clientId: 'test-client', scopes: 'openid,AdobeID', imsEnvironment: 'prod', models: [] },
  usage: { usage: { weekly: { status: 'ok', percent: 42, resetsAt: '2026-10-15T00:00:00Z' } } },
};

export const WATCH = 3 * 60 * 1000;

const reply = Buffer.concat([
  eventFrame('messageStart', { role: 'assistant' }),
  eventFrame('contentBlockDelta', { contentBlockIndex: 0, delta: { text: 'Hello from ' } }),
  eventFrame('contentBlockDelta', { contentBlockIndex: 0, delta: { text: 'the owner.' } }),
  eventFrame('contentBlockStop', { contentBlockIndex: 0 }),
  eventFrame('messageStop', { stopReason: 'end_turn' }),
  eventFrame('metadata', {
    usage: { inputTokens: 3, outputTokens: 5, totalTokens: 8 },
    metrics: { latencyMs: 1 },
  }),
]);

const looking = Buffer.concat([
  eventFrame('messageStart', { role: 'assistant' }),
  eventFrame('contentBlockDelta', {
    contentBlockIndex: 0,
    delta: { text: 'Let me look around this SLICC first.' },
  }),
  eventFrame('contentBlockStop', { contentBlockIndex: 0 }),
  eventFrame('contentBlockStart', {
    contentBlockIndex: 1,
    start: { toolUse: { toolUseId: 'look-1', name: 'bash' } },
  }),
  eventFrame('contentBlockDelta', {
    contentBlockIndex: 1,
    delta: { toolUse: { input: JSON.stringify({ command: 'ls /' }) } },
  }),
  eventFrame('contentBlockStop', { contentBlockIndex: 1 }),
  eventFrame('messageStop', { stopReason: 'tool_use' }),
  eventFrame('metadata', {
    usage: { inputTokens: 3, outputTokens: 9, totalTokens: 12 },
    metrics: { latencyMs: 1 },
  }),
]);

const SUDO = [
  ['Sudo once', 'sudo-once', 'sudo ls -la /etc'],
  ['Sudo always', 'sudo-always', 'sudo ls -la /root'],
  ['Sudo again', 'sudo-again', 'sudo ls -la /root'],
];

const stream = (blocks, stopReason) =>
  Buffer.concat([
    eventFrame('messageStart', { role: 'assistant' }),
    ...blocks,
    eventFrame('messageStop', { stopReason }),
    eventFrame('metadata', {
      usage: { inputTokens: 3, outputTokens: 5, totalTokens: 8 },
      metrics: { latencyMs: 1 },
    }),
  ]);

const spoken = (words) =>
  stream(
    [
      eventFrame('contentBlockDelta', { contentBlockIndex: 0, delta: { text: words } }),
      eventFrame('contentBlockStop', { contentBlockIndex: 0 }),
    ],
    'end_turn'
  );

const runs = (id, command) =>
  stream(
    [
      eventFrame('contentBlockStart', {
        contentBlockIndex: 0,
        start: { toolUse: { toolUseId: id, name: 'bash' } },
      }),
      eventFrame('contentBlockDelta', {
        contentBlockIndex: 0,
        delta: { toolUse: { input: JSON.stringify({ command }) } },
      }),
      eventFrame('contentBlockStop', { contentBlockIndex: 0 }),
    ],
    'tool_use'
  );

const routine = (body) => judgeAnswers(body);

export let release = null;

const held = new Promise((resolve) => {
  release = resolve;
});

export let holding = false;

const lastTurn = (body) => {
  try {
    const sent = JSON.parse(body.toString());
    return {
      tools: !!sent.toolConfig?.tools?.length,
      content: sent.messages?.at(-1)?.content ?? [],
    };
  } catch {
    return { tools: false, content: [] };
  }
};

export const owners = await launch({ tools: false, intercept: [], agent: true, timeout: 60000 });

export const followers = await launch({
  tools: false,
  agent: true,
  timeout: 60000,
  args: ['--disable-features=IsolateSandboxedIframes'],
});

export const asked = [];

const llm = await fakeLlm(owners.cdp, {
  hosts: [BEDROCK, ADOBE, 'https://registry.npmjs.org/'],
  answer: async (request, body) => {
    if (request.url.startsWith('https://registry.npmjs.org/')) {
      const type = request.url.endsWith('.tgz') ? 'application/octet-stream' : 'application/json';
      return { status: 200, headers: [['content-type', type]], body: await download(request.url) };
    }
    if (request.url.startsWith(`${ADOBE}v1/ai/run`))
      return {
        status: 200,
        headers: [['content-type', 'application/json']],
        body: Buffer.from(JSON.stringify(routine(body))),
      };
    if (request.url.startsWith(ADOBE))
      return {
        status: 200,
        headers: [['content-type', 'application/json']],
        body: Buffer.from(
          JSON.stringify(request.url.endsWith('/v1/config') ? adobe.config : adobe.usage)
        ),
      };
    if (!request.url.startsWith(BEDROCK))
      return { status: 404, headers: [], body: Buffer.alloc(0) };
    asked.push(body.toString());
    const turn = lastTurn(body);
    const result = turn.content.find((item) => item.toolResult)?.toolResult?.toolUseId;
    if (SUDO.some(([, id]) => id === result))
      return {
        status: 200,
        headers: [['content-type', 'application/vnd.amazon.eventstream']],
        body: spoken(`Ran ${result}.`),
      };
    const sudo = SUDO.find(([prompt]) => turn.content.some((item) => item.text?.includes(prompt)));
    if (turn.tools && sudo)
      return {
        status: 200,
        headers: [['content-type', 'application/vnd.amazon.eventstream']],
        body: runs(sudo[1], sudo[2]),
      };
    if (turn.tools && turn.content.some((item) => item.text?.includes('Say hello')))
      return {
        status: 200,
        headers: [['content-type', 'application/vnd.amazon.eventstream']],
        body: looking,
      };
    if (turn.content.some((item) => item.toolResult) && !holding) {
      holding = true;
      await held;
    }
    return {
      status: 200,
      headers: [['content-type', 'application/vnd.amazon.eventstream']],
      body: reply,
    };
  },
});

after(async () => {
  await llm.close();
  await Promise.all([owners.close(), followers.close()]);
});

export const dialog = () => {
  const deep = (root) => {
    const found = root.querySelector('slicc-confirm');
    if (found) return found;
    for (const element of root.querySelectorAll('*')) {
      const inner = element.shadowRoot && deep(element.shadowRoot);
      if (inner) return inner;
    }
    return null;
  };
  return deep(document)?.shadowRoot?.querySelector('dialog[open]') ?? null;
};

export async function inFrames(page, fn) {
  const { frameTree } = await page.send('Page.getFrameTree');
  const frames = [];
  const walk = (node) => {
    for (const child of node.childFrames ?? []) {
      frames.push(child.frame.id);
      walk(child);
    }
  };
  walk(frameTree);
  const results = [];
  for (const frameId of frames) {
    const world = await page
      .send('Page.createIsolatedWorld', { frameId, worldName: 'follow-pi' })
      .catch(() => null);
    if (!world) continue;
    const { result } = await page.send('Runtime.evaluate', {
      contextId: world.executionContextId,
      expression: `(${fn})()`,
      awaitPromise: true,
      returnByValue: true,
    });
    results.push(result?.value);
  }
  return results;
}

export const owned = (page) =>
  page.evaluate(() => {
    const { agent } = document.querySelector('slicc-app').model;
    return JSON.stringify({
      agents: agent.list().map((a) => [a.id, a.kind, !!a.frozen]),
      frozen: agent.frozen().length,
      messages: agent.messages(agent.active()).filter((message) => message.kind !== 'notice')
        .length,
      busy: agent.busy(agent.active()),
      queue: agent.queue(agent.active()).length,
    });
  });

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export const notices = (page) =>
  page.evaluate(() => {
    const { agent } = document.querySelector('slicc-app').model;
    return agent
      .messages(agent.active())
      .filter((message) => message.kind === 'notice')
      .map((message) => message.text);
  });

export async function refusedOnly(page, from, at = 1) {
  for (let i = 0; i < 100 && (await notices(page)).length < from + at; i += 1) await pause(100);
  await pause(2000);
  const refusals = (await notices(page)).slice(from);
  assert.equal(refusals.length, at, `expected ${at} refusals, saw: ${refusals.join('\n')}`);
  for (const refusal of refusals) assert.match(refusal, /^This page is view-only, so it can't /);
}

export const said = (page) =>
  page.evaluate(() => {
    const { agent } = document.querySelector('slicc-app').model;
    return agent ? JSON.stringify(agent.messages(agent.active())) : '';
  });
