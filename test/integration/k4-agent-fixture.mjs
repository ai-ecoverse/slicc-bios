import { after } from 'node:test';
import { download } from '../../node_modules/@ai-ecoverse/slicc-shared-web/harness/cdn.mjs';
import { launch } from './chrome.mjs';
import { eventFrame, fakeLlm } from './fake-llm.mjs';

export const KEY = 'dummy-bedrock-key-0000';

const BEDROCK = 'https://bedrock-runtime.us-west-2.amazonaws.com/';

const usage = eventFrame('metadata', {
  usage: { inputTokens: 3, outputTokens: 5, totalTokens: 8 },
  metrics: { latencyMs: 1 },
});

const text = (said) =>
  Buffer.concat([
    eventFrame('messageStart', { role: 'assistant' }),
    eventFrame('contentBlockDelta', { contentBlockIndex: 0, delta: { text: said } }),
    eventFrame('contentBlockStop', { contentBlockIndex: 0 }),
    eventFrame('messageStop', { stopReason: 'end_turn' }),
    usage,
  ]);

const bash = (id, command) =>
  Buffer.concat([
    eventFrame('messageStart', { role: 'assistant' }),
    eventFrame('contentBlockStart', {
      contentBlockIndex: 0,
      start: { toolUse: { toolUseId: id, name: 'bash' } },
    }),
    eventFrame('contentBlockDelta', {
      contentBlockIndex: 0,
      delta: { toolUse: { input: JSON.stringify({ command }) } },
    }),
    eventFrame('contentBlockStop', { contentBlockIndex: 0 }),
    eventFrame('messageStop', { stopReason: 'tool_use' }),
    usage,
  ]);

export const bodies = [];

function answer(body) {
  bodies.push(body.toString());
  let sent = {};
  try {
    sent = JSON.parse(body.toString());
  } catch {}
  const content = sent.messages?.at(-1)?.content ?? [];
  const said = content.map((item) => item.text ?? '').join(' ');
  const result = content.find((item) => item.toolResult)?.toolResult?.toolUseId;
  if (result === 'grant-1') return text('The harbor token reached the command.');
  if (sent.toolConfig?.tools?.length && said.includes('Use the harbor token'))
    return bash('grant-1', 'printenv HARBOR_TOKEN; printf "%s" "$HARBOR_TOKEN" | wc -c');
  if (result === 'python-1') return text('Python came through.');
  if (sent.toolConfig?.tools?.length && said.includes('Run the Python script'))
    return bash(
      'python-1',
      'cd && bash /tmp/python-steps.sh > /tmp/python-agent 2>&1; tail -5 /tmp/python-agent'
    );
  if (result === 'bytes-1') return text('The output came through.');
  if (sent.toolConfig?.tools?.length && said.includes('Show the bytes'))
    return bash(
      'bytes-1',
      `jq --version; echo '{"a":1}' | jq -c .; printf 'cat-said-hi\\n' > /tmp/c && cat /tmp/c; echo bytes-$((40 + 2))`
    );
  if (result === 'sudo-1') return text('Seven said no, so I left /root alone.');
  if (result === 'rules-1') return text('Seven said no, so the secret rules are unchanged.');
  if (sent.toolConfig?.tools?.length && said.includes('Change the rules'))
    return bash('rules-1', 'echo allow = true | sudo tee /etc/fnox/config.toml');
  if (result === 'loop-1') return text('The loop ended.');
  if (sent.toolConfig?.tools?.length && said.includes('Loop sudo'))
    return bash(
      'loop-1',
      'for i in 1 2 3 4 5 6; do sudo ls -la /root > /dev/null 2>> /tmp/stop-loop.log; echo "try-$i=$?" >> /tmp/stop-loop.log; done; echo loop-done >> /tmp/stop-loop.log'
    );
  if (sent.toolConfig?.tools?.length && said.includes('List root'))
    return bash('sudo-1', 'whoami; sudo ls -la /root');
  return text('Done.');
}

export const KIMI = 'https://auth.kimi.com/api/oauth/';

export const DEVICE = {
  device: 'dev-code-4f1c2b9e7a',
  user: 'HRBR-7K2Q',
  access: 'kimi-access-token-9c3e1d5f',
  refresh: 'kimi-refresh-token-2a8b6e0d',
  approved: false,
};

export const asked = [];

const json = (status, value) => ({
  status,
  headers: [['content-type', 'application/json']],
  body: Buffer.from(JSON.stringify(value)),
});

function kimi(url, body) {
  const form = new URLSearchParams(body);
  if (url === `${KIMI}device_authorization`)
    return json(200, {
      device_code: DEVICE.device,
      user_code: DEVICE.user,
      verification_uri: 'https://auth.kimi.example/device',
      verification_uri_complete: 'https://auth.kimi.example/device',
      interval: 1,
      expires_in: 600,
    });
  if (url !== `${KIMI}token` || form.get('device_code') !== DEVICE.device)
    return json(400, { error: 'invalid_request' });
  if (!DEVICE.approved) return json(400, { error: 'authorization_pending' });
  return json(200, {
    access_token: DEVICE.access,
    refresh_token: DEVICE.refresh,
    token_type: 'Bearer',
    expires_in: 3600,
  });
}

export const chrome = await launch({ intercept: [], agent: true, timeout: 60000 });

const llm = await fakeLlm(chrome.cdp, {
  hosts: [BEDROCK, KIMI, 'https://registry.npmjs.org/'],
  answer: async (request, body) => {
    asked.push({ url: request.url, body: body.toString() });
    if (request.url.startsWith(KIMI)) return kimi(request.url, body.toString());
    if (request.url.startsWith('https://registry.npmjs.org/')) {
      const type = request.url.endsWith('.tgz') ? 'application/octet-stream' : 'application/json';
      return { status: 200, headers: [['content-type', type]], body: await download(request.url) };
    }
    if (!request.url.startsWith(BEDROCK))
      return { status: 404, headers: [], body: Buffer.alloc(0) };
    return {
      status: 200,
      headers: [['content-type', 'application/vnd.amazon.eventstream']],
      body: answer(body),
    };
  },
});

after(async () => {
  await llm.close();
  await chrome.close();
});

export const find = (selector) => {
  const walk = (root) => {
    const found = root.querySelector(selector);
    if (found) return found;
    for (const element of root.querySelectorAll('*')) {
      const inner = element.shadowRoot && walk(element.shadowRoot);
      if (inner) return inner;
    }
    return null;
  };
  return walk(document);
};
