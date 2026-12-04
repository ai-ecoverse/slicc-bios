import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { download } from '../../node_modules/@ai-ecoverse/slicc-shared-web/harness/cdn.mjs';
import { agentState, agentUp, connectAccount, connected, listsAccount, ready } from './bios.mjs';
import { launch } from './chrome.mjs';
import { startHub } from './fake-hub.mjs';
import { eventFrame, fakeLlm } from './fake-llm.mjs';

const KEY = 'dummy-bedrock-key-0000';
const BEDROCK = 'https://bedrock-runtime.us-west-2.amazonaws.com/';
const DEVICE = 'cones device node';
const HOLD = 'CONES-HOLD-MAIN-7Q';
const ASK = 'CONES-ASK-RESEARCH-7Q';
const ANSWER = 'CONES-ANSWER-RESEARCH-7Q';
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

const held = Promise.withResolvers();
const chrome = await launch({ tools: false, intercept: [], agent: true, timeout: 60000 });
const llm = await fakeLlm(chrome.cdp, {
  hosts: [BEDROCK, 'https://registry.npmjs.org/'],
  answer: async (request, body) => {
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
    if (body.toString().includes(HOLD)) await held.promise;
    return {
      status: 200,
      headers: [['content-type', 'application/vnd.amazon.eventstream']],
      body: stream,
    };
  },
});
const hub = await startHub();
after(async () => {
  held.resolve();
  hub.close();
  await llm.close();
  await chrome.close();
});

const asked = (text) =>
  llm.requests.filter((r) => r.url.startsWith(BEDROCK) && r.body.includes(text));

async function poll(what, check, ms = 60000) {
  const deadline = Date.now() + ms;
  let last;
  while (Date.now() < deadline) {
    last = await check();
    if (last.done) return last.value;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.fail(`waited ${ms} ms for ${what}; last saw ${JSON.stringify(last.value)}`);
}

test('cones lists two real cones, and a prompt with cone reaches the idle one while the shown one stays busy and untouched', {
  timeout: 30 * 60 * 1000,
}, async (t) => {
  const page = await chrome.page(t);
  await page.goto('/manifest.json');
  await page.evaluate((url) => localStorage.setItem('slicc-os.tray-hub', url), hub.url);
  await page.goto('/');
  await ready(page);
  await agentUp(page);
  await listsAccount(page, 'amazon-bedrock');
  await connectAccount(page, 'amazon-bedrock', KEY);
  await connected(page, 'amazon-bedrock');
  const joinUrl = await page.within(
    60000,
    () => document.querySelector('slicc-app').model.network.status().links?.joinUrl
  );

  const made = await page.evaluate(async () => {
    const agent = document.querySelector('slicc-app').model.agent;
    const shown = agent.active();
    const research = await agent.createCone('research');
    return { shown, research: research.id, active: agent.active() };
  });
  assert.equal(made.active, made.shown, 'creating a cone moved the tab');
  await page.evaluate(
    (shown, text) => document.querySelector('slicc-app').model.agent.send(shown, text),
    made.shown,
    `Keep working on ${HOLD}`
  );
  await poll('the shown cone to ask the model', () => {
    const value = asked(HOLD).length;
    return { done: value > 0, value };
  });

  const raw = await page.tab();
  await raw.goto('/manifest.json');
  const open = (meta, { lines = 0 } = {}) =>
    raw.evaluate(
      async (join, name, meta, lines) => {
        if (!globalThis.node) {
          const { createLeaders } = await import('/seed/leaders.js');
          const { certificate, hubClient } = await import('/seed/follow.js');
          globalThis.node = createLeaders({
            post: hubClient({ origin: null, fetch: (...args) => fetch(...args) }),
            name,
            cert: (hub) => certificate(`elsewhere:${hub}`),
          });
        }
        try {
          const { stream } = await globalThis.node.open(join, { kind: 'agent', ...meta });
          const read = [];
          let text = '';
          let state = 'open';
          while (read.length < lines) {
            const chunk = await Promise.race([
              stream.read(),
              new Promise((resolve) => setTimeout(() => resolve('late'), 60000)),
            ]);
            if (chunk === 'late' || !chunk) {
              state = chunk === 'late' ? 'late' : 'ended';
              break;
            }
            text += new TextDecoder().decode(chunk);
            const parts = text.split('\n');
            text = parts.pop();
            read.push(...parts.map((part) => JSON.parse(part)));
            if (read.at(-1)?.t === 'end') break;
          }
          stream.close();
          return { opened: stream.info, lines: read, state };
        } catch (error) {
          return { code: error.code, message: error.message };
        }
      },
      joinUrl,
      DEVICE,
      meta,
      lines
    );
  const refused = await open({ op: 'cones' });
  assert.equal(refused.code, 'EACCES', JSON.stringify(refused));
  const device = await page.within(
    60000,
    (name) =>
      document
        .querySelector('slicc-app')
        .model.network.status()
        .links?.devices.find((d) => d.name === name && d.state === 'connected'),
    DEVICE
  );
  await page.evaluate(
    (id) => document.querySelector('slicc-app').model.network.setAccess(id, 'control', true),
    device.id
  );

  const listed = await poll('the shown cone running and research idle in cones', async () => {
    const answer = await open({ op: 'cones' });
    const cones = answer.opened?.cones ?? [];
    const shown = cones.find((cone) => cone.id === answer.opened.shown);
    const research = cones.filter((cone) => cone.name === 'research');
    return {
      done: cones.length === 2 && shown?.status === 'running' && research[0]?.status === 'idle',
      value: answer,
    };
  });
  assert.deepEqual(Object.keys(listed.opened).sort(), [
    'cones',
    'instance',
    'reportedAt',
    'shown',
    'v',
  ]);
  assert.equal(listed.opened.v, 1);
  for (const cone of listed.opened.cones) {
    assert.deepEqual(Object.keys(cone).sort(), ['id', 'name', 'queued', 'status']);
    assert.match(cone.id, /^[A-Za-z0-9_-]{22}$/);
  }
  const main = listed.opened.cones.find((cone) => cone.id === listed.opened.shown);
  const research = listed.opened.cones.find((cone) => cone.name === 'research');
  assert.notEqual(main.id, research.id);
  assert.doesNotMatch(JSON.stringify(listed.opened), new RegExp(`${made.research}|${HOLD}`));

  const before = await page.evaluate((shown) => {
    const agent = document.querySelector('slicc-app').model.agent;
    return {
      active: agent.active(),
      busy: agent.busy(shown),
      messages: JSON.stringify(agent.messages(shown)),
      queue: JSON.stringify(agent.queue(shown)),
    };
  }, made.shown);
  assert.equal(before.busy, true);

  const rejected = await open({ op: 'prompt', text: `untargeted ${ASK}`, whenBusy: 'reject' });
  assert.equal(rejected.code, 'EBUSY', JSON.stringify(rejected));

  const prompted = await open(
    { op: 'prompt', text: `Look up ${ASK}`, whenBusy: 'reject', cone: research.id },
    { lines: 100 }
  );
  if (prompted.code || prompted.lines.at(-1)?.t !== 'end')
    assert.fail(`the targeted prompt: ${JSON.stringify(prompted)}\n${await agentState(page)}`);
  assert.deepEqual(prompted.opened, { delivered: 'run', cone: research.id });
  assert.equal(prompted.lines[0].t, 'user');
  assert.equal(prompted.lines[0].text, `Look up ${ASK}`);
  assert.equal(
    prompted.lines
      .filter((line) => line.t === 'text')
      .map((line) => line.delta)
      .join(''),
    ANSWER
  );
  assert.deepEqual(prompted.lines.at(-1), { t: 'end', reason: 'stop' });
  const reached = asked(`Look up ${ASK}`);
  assert.ok(reached.length > 0);
  assert.ok(
    reached.every((request) => !request.body.includes(HOLD)),
    'the shown cone saw it'
  );
  assert.equal(asked(`untargeted ${ASK}`).length, 0);

  const afterwards = await page.evaluate(
    (shown, research) => {
      const agent = document.querySelector('slicc-app').model.agent;
      return {
        active: agent.active(),
        busy: agent.busy(shown),
        messages: JSON.stringify(agent.messages(shown)),
        queue: JSON.stringify(agent.queue(shown)),
        research: JSON.stringify(agent.messages(research)),
      };
    },
    made.shown,
    made.research
  );
  assert.deepEqual(
    { ...afterwards, research: undefined },
    { ...before, research: undefined },
    'the shown cone changed'
  );
  assert.match(afterwards.research, new RegExp(ASK));

  const watched = await open({ op: 'watch', busy: true, cone: research.id });
  assert.equal(watched.opened?.cone, research.id, JSON.stringify(watched));
  assert.equal(typeof watched.opened.head, 'string');
  const aborted = await open({ op: 'abort', cone: research.id });
  assert.deepEqual(aborted.opened, { aborted: false, cone: research.id });
  const unknown = await open({ op: 'prompt', text: 'nobody', cone: 'AAAAAAAAAAAAAAAAAAAAAA' });
  assert.deepEqual(unknown, { code: 'ENOENT', message: 'no cone has that id' });
  assert.equal(
    await page.evaluate(
      (shown) => document.querySelector('slicc-app').model.agent.busy(shown),
      made.shown
    ),
    true,
    'the abort reached the shown cone'
  );
  held.resolve();
});
