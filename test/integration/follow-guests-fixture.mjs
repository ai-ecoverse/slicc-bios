import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { after } from 'node:test';
import { download } from '../../node_modules/@ai-ecoverse/slicc-shared-web/harness/cdn.mjs';
import { agentUp, connectAccount, listsAccount, ready } from './bios.mjs';
import { launch } from './chrome.mjs';
import { model, startHub } from './fake-hub.mjs';
import { eventFrame, fakeLlm } from './fake-llm.mjs';
import { rtcSeen, traceRtc } from './rtc-trace.mjs';
import { shoot } from './shots.mjs';

export const KEY = 'dummy-bedrock-key-0000';

const BEDROCK = 'https://bedrock-runtime.us-west-2.amazonaws.com/';

export const CALENDAR = 'https://calendar.example.com/';

export const LABEL = 'Anna';

const REFUSED = 'This guest link isn’t valid any more.';

export const EARLIER = { asked: 'Plan the surprise party', answer: 'The cake comes at noon.' };

const EVENTS = [['content-type', 'application/vnd.amazon.eventstream']];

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

const GIFT = 'The gift is a telescope.';

export const LEAVE = 'sleep 3600 > /dev/null 2>&1 & disown';

export const LEFT = ['sleep 3600'];

const TRY = [
  'exec 2>&1',
  'id -un',
  'sudo -n true; echo "sudo=$?"',
  'echo \'17 3 * * * true\' | crontab -; echo "crontab=$?"',
  '(exec 3<> /dev/tcp/127.0.0.1/3128); echo "net=$?"',
  'ls /mnt; echo "mnt=$?"',
  'cat /home/cone/gift.txt; echo "cat=$?"',
].join('\n');

const uses = (id, name, input) =>
  stream(
    [
      eventFrame('contentBlockStart', {
        contentBlockIndex: 0,
        start: { toolUse: { toolUseId: id, name } },
      }),
      eventFrame('contentBlockDelta', {
        contentBlockIndex: 0,
        delta: { toolUse: { input: JSON.stringify(input) } },
      }),
      eventFrame('contentBlockStop', { contentBlockIndex: 0 }),
    ],
    'tool_use'
  );

const runs = (id, command) => uses(id, 'bash', { command });

const reads = (id) => uses(id, 'read', { path: '/home/cone/gift.txt' });

const NEXT = {
  'owner-look': () => spoken('Done looking.'),
  'guest-try': () => reads('guest-read-1'),
  'guest-read-1': () => reads('guest-read-2'),
  'guest-read-2': () => spoken('Done trying.'),
  'owner-sudo': () => spoken('Sudo answered.'),
};

const scripts = new Map();

export function script(words, id, command, answer) {
  scripts.set(words, () => runs(id, command));
  NEXT[id] = () => spoken(answer);
}

export function plan(words, id, steps, answer) {
  const step = (at) => (at < steps.length ? uses(`${id}-${at}`, ...steps[at]) : spoken(answer));
  scripts.set(words, () => step(0));
  for (const at of steps.keys()) NEXT[`${id}-${at}`] = () => step(at + 1);
}

const LABELS = [
  ['Give this chat a title', 'Street party on 14 June'],
  ['shopping-list.csv', 'Working on the shopping list'],
  ['budget.md', 'Reading the budget'],
  ['Label this', 'Working in the guest folder'],
];

function labelled({ content }) {
  const text = content.map((item) => item.text ?? '').join(' ');
  return LABELS.find(([words]) => text.includes(words))?.[1];
}

function mcp({ method, url }, raw) {
  if (!url.startsWith(CALENDAR)) return null;
  if (method !== 'POST') return { status: 405, headers: [], body: Buffer.alloc(0) };
  const call = JSON.parse(raw.toString());
  if (call.id === undefined) return { status: 202, headers: [], body: Buffer.alloc(0) };
  const results = {
    initialize: {
      protocolVersion: call.params?.protocolVersion,
      capabilities: { tools: {} },
      serverInfo: { name: 'calendar', version: '1.0.0' },
    },
    'tools/list': {
      tools: [{ name: 'events', description: 'Lists events', inputSchema: { type: 'object' } }],
    },
    'tools/call': { content: [{ type: 'text', text: '14 June: street party, from 15:00.' }] },
  };
  const result = results[call.method] ?? {};
  return {
    status: 200,
    headers: [['content-type', 'application/json']],
    body: Buffer.from(JSON.stringify({ jsonrpc: '2.0', id: call.id, result })),
  };
}

const lastTurn = (body) => {
  try {
    const sent = JSON.parse(body.toString());
    const from = sent.messages.findLastIndex(({ role }) => role === 'assistant') + 1;
    return {
      tools: !!sent.toolConfig?.tools?.length,
      content: sent.messages.slice(from).flatMap(({ content }) => content),
    };
  } catch {
    return { tools: false, content: [] };
  }
};

let release = null;

const held = new Promise((resolve) => {
  release = resolve;
});

let holding = false;

export const asked = [];

export const owners = await launch({ tools: false, intercept: [], agent: true, timeout: 60000 });

export const guests = await launch({
  tools: false,
  agent: true,
  timeout: 60000,
  args: ['--disable-features=IsolateSandboxedIframes'],
});

const llm = await fakeLlm(owners.cdp, {
  hosts: [BEDROCK, CALENDAR, 'https://registry.npmjs.org/'],
  answer: async (request, body) => {
    const served = mcp(request, body);
    if (served) return served;
    if (request.url.startsWith('https://registry.npmjs.org/')) {
      const type = request.url.endsWith('.tgz') ? 'application/octet-stream' : 'application/json';
      return { status: 200, headers: [['content-type', type]], body: await download(request.url) };
    }
    if (!request.url.startsWith(BEDROCK))
      return { status: 404, headers: [], body: Buffer.alloc(0) };
    asked.push(body.toString());
    const turn = lastTurn(body);
    const label = turn.tools ? null : labelled(turn);
    if (label) return { status: 200, headers: EVENTS, body: spoken(label) };
    const says = (text) => turn.content.some((item) => item.text?.includes(text));
    const result = turn.content.find((item) => item.toolResult)?.toolResult?.toolUseId;
    if (NEXT[result]) return { status: 200, headers: EVENTS, body: NEXT[result]() };
    const scripted = [...scripts].find(([words]) => turn.tools && says(words));
    if (scripted) return { status: 200, headers: EVENTS, body: scripted[1]() };
    if (turn.tools && says('Try what you can do'))
      return { status: 200, headers: EVENTS, body: runs('guest-try', TRY) };
    if (turn.tools && says('Look around')) {
      holding = true;
      await held;
      return {
        status: 200,
        headers: EVENTS,
        body: runs('owner-look', 'id -un && ls / && echo seen-$((40 + 2))'),
      };
    }
    if (turn.tools && says('Use sudo'))
      return { status: 200, headers: EVENTS, body: runs('owner-sudo', 'sudo ls -la /etc') };
    if (says('Not a steer'))
      return { status: 200, headers: EVENTS, body: spoken('Got the follow-up from Anna.') };
    if (says(EARLIER.asked)) return { status: 200, headers: EVENTS, body: spoken(EARLIER.answer) };
    if (says('Hello from Anna'))
      return { status: 200, headers: EVENTS, body: spoken('Nice to meet you, Anna.') };
    return { status: 200, headers: EVENTS, body: spoken('Hello from the owner.') };
  },
});

after(async () => {
  await llm.close();
  await Promise.all([owners.close(), guests.close()]);
});

export function deep() {
  window.deep = (...path) => {
    const find = (root, selector) => {
      const found = root.querySelector(selector);
      if (found) return found;
      for (const element of root.querySelectorAll('*')) {
        const inner = element.shadowRoot && find(element.shadowRoot, selector);
        if (inner) return inner;
      }
      return null;
    };
    let node = document;
    for (const selector of path) {
      node = find(node.shadowRoot ?? node, selector);
      if (!node) return null;
    }
    return node;
  };
  window.netPanel = () =>
    window.deep('slicc-dock')?.content?.('network')?.shadowRoot ??
    window.deep('slicc-network')?.shadowRoot ??
    null;
  window.invite = (selector) =>
    window.deep('slicc-guest-invite')?.shadowRoot?.querySelector(selector);
  window.programsOf = async (user) => {
    const client = await window.sliccKernelClient();
    try {
      const passwd = await client.fs.readText('/etc/passwd');
      const uid = Number(new RegExp(`^${user}:[^:]*:(\\d+):`, 'm').exec(passwd)[1]);
      return (await client.ps())
        .filter((row) => row.uid === uid && row.state !== 'Z')
        .map(({ argv }) => argv.join(' '));
    } finally {
      await client.close();
    }
  };
}

export async function startPair(t, { init, files = {}, prepare } = {}) {
  const hub = await startHub();
  t.after(() => hub.close());
  const owner = await owners.page(t);
  const guest = await guests.page(t);
  await owner.init(traceRtc);
  await guest.init(traceRtc);
  await owner.init(deep);
  await owner.init(() => {
    globalThis.sliccKernelDebug = true;
  });
  if (init) await owner.init(init);
  for (const [path, body] of Object.entries(files)) owners.overrides.set(path, body);
  await guest.init(deep);
  await owner.goto('/');
  await ready(owner);
  await owner.evaluate((url) => localStorage.setItem('slicc-os.tray-hub', url), hub.url);
  await prepare?.(owner);
  await owner.reload();
  await ready(owner);
  await guest.goto('/');
  await ready(guest);
  await Promise.all([
    agentUp(owner, { label: 'owner agent' }),
    agentUp(guest, { label: 'guest browser agent' }),
  ]);
  await listsAccount(owner, 'amazon-bedrock');
  await connectAccount(owner, 'amazon-bedrock', KEY);
  await owner.until(
    () => document.querySelector('slicc-app').model.network.status().links?.sync === 'ready'
  );
  return { guest, hub, owner };
}

export async function joined(guest) {
  await guest
    .within(
      10 * 60 * 1000,
      () => document.querySelector('slicc-chat')?.model?.seat?.label === 'Anna'
    )
    .catch(async (error) => {
      const state = await guest.evaluate(
        () => document.querySelector('[data-seat-state]')?.textContent
      );
      throw new Error(
        `the guest page never joined: ${error.message}\nstate: ${state}\nconsole:\n${guest.console.slice(-15).join('\n')}`
      );
    });
}

export const guestBack = (guest, owner) =>
  guest
    .within(60000, () => {
      const chat = document.querySelector('slicc-chat');
      return !chat.hidden && chat.model?.seat?.label === 'Anna';
    })
    .catch(async (error) => {
      const state = await guest.evaluate(
        () => document.querySelector('[data-seat-state]')?.textContent
      );
      throw new Error(
        `the guest never came back: ${error.message}\nstate: ${state}\nseats: ${JSON.stringify(await seats(owner))}\nguest's WebRTC: ${await rtcSeen(guest)}\nowner's WebRTC: ${await rtcSeen(owner)}`
      );
    });

export const onlyRuns = (owner, user, wanted) =>
  owner
    .within(
      20000,
      async (name, programs) => (await window.programsOf(name)).join() === programs,
      user,
      wanted.join()
    )
    .catch(async () => {
      const programs = await owner.evaluate((name) => window.programsOf(name), user);
      assert.deepEqual(programs, wanted, `the programs of ${user} after 20 s`);
    });

export const asGuest = (owner, user, command) =>
  owner.evaluate(
    async (name, script) => {
      const client = await window.sliccKernelClient();
      const options = { cwd: `/var/guests/${name}`, user: name };
      try {
        const { status, stderr } = await client.run(['bash', '-c', script], options);
        if (status) throw new Error(stderr);
      } finally {
        await client.close();
      }
    },
    user,
    command
  );

export const seats = (page) =>
  page.evaluate(() =>
    (document.querySelector('slicc-app').model.guests?.list() ?? []).map((seat) => ({
      id: seat.id,
      label: seat.label,
      agentId: seat.agentId,
      expiresAt: seat.expiresAt,
      connected: seat.connected,
    }))
  );

export const transcript = (page) =>
  page.evaluate(() => {
    const { agent } = document.querySelector('slicc-app').model;
    return JSON.stringify(agent.messages(agent.active()));
  });

export const guestSaid = (page) =>
  page.evaluate(() => {
    const { agent } = document.querySelector('slicc-chat').model ?? {};
    return agent ? JSON.stringify(agent.messages(agent.active())) : '';
  });

export async function guestSeesFromInvitation(guest) {
  await guest.until(() => {
    const { shadowRoot } = document.querySelector('slicc-chat');
    const line = shadowRoot.querySelector('.notice[data-id="earlier"]')?.textContent;
    return line?.includes('The conversation began earlier.') && !shadowRoot.querySelector('.older');
  });
  const page = await guest.evaluate(() => {
    const text = (root) =>
      [...root.querySelectorAll('*')]
        .map((element) => (element.shadowRoot ? text(element.shadowRoot) : ''))
        .join(' ') + root.textContent;
    return text(document.querySelector('slicc-chat').shadowRoot);
  });
  assert.match(page, /Welcome, Anna/);
  const seen = { model: await guestSaid(guest), page };
  for (const [where, text] of Object.entries(seen))
    for (const earlier of Object.values(EARLIER))
      assert.ok(!text.includes(earlier), `the guest’s ${where} has “${earlier}”`);
}

export async function shootGuest(page, name) {
  const capture = async (file, clip) => {
    await page.within(10000, async () => {
      await document.fonts.ready;
      const chat = document.querySelector('slicc-chat');
      const turns = chat.shadowRoot?.querySelectorAll('swc-conversation-turn').length ?? 0;
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      return !chat.hidden && turns > 0 && chat.updateComplete.then(() => true);
    });
    const { data } = await page.send('Page.captureScreenshot', {
      format: 'png',
      ...(clip ? { clip } : {}),
    });
    await writeFile(new URL(file, page.dir), Buffer.from(data, 'base64'));
  };
  const scheme = async (value) => {
    await page.send('Emulation.setEmulatedMedia', {
      features: [{ name: 'prefers-color-scheme', value }],
    });
    await page.until(
      (value) => document.querySelector('.swc-theme').classList.contains(`swc-theme--${value}`),
      value
    );
  };
  await page.send('Emulation.setDeviceMetricsOverride', {
    width: 1280,
    height: 800,
    deviceScaleFactor: 1,
    mobile: false,
  });
  for (const color of ['light', 'dark']) {
    await scheme(color);
    await capture(`${name}-${color}-1280.png`);
  }
  await scheme('light');
  await page.send('Emulation.setDeviceMetricsOverride', {
    width: 420,
    height: 800,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await capture(`${name}-light-420.png`, { x: 0, y: 0, width: 420, height: 800, scale: 1 });
  await page.send('Emulation.clearDeviceMetricsOverride');
  await page.send('Emulation.setEmulatedMedia', { features: [] });
}

function probeLink(url, name) {
  return (async () => {
    const { createFollow, hubClient, hubOrigin } = await import('/os/follow.js');
    const follow = createFollow({
      kept: { hub: hubOrigin(url), url },
      storage: { setItem() {}, removeItem() {} },
      post: hubClient({ origin: null, fetch: (...args) => fetch(...args) }),
      makePeer: (config) => new RTCPeerConnection(config),
      cert: () => RTCPeerConnection.generateCertificate({ name: 'ECDSA', namedCurve: 'P-256' }),
      forget: async () => undefined,
      hello: () => ({ name, mode: 'remote', kind: 'guest', caps: [], node: name }),
    });
    window[name] = follow;
    follow.start();
    return true;
  })();
}

function probeStreams() {
  return (async () => {
    const outcome = (opening) =>
      opening.then(
        (stream) => {
          stream.close();
          return 'opened';
        },
        (error) => error.code ?? error.message
      );
    const refused = {};
    for (const kind of [
      'terminal',
      'kernel',
      'fs',
      'agent',
      'mounts',
      'browsers',
      'tcp',
      'http',
      'resolve',
      'join',
      'permissions',
      'unlink',
      'vault',
    ])
      refused[kind] = await outcome(window.probe.open({ kind }));
    const { linkEndpoint, connectAgent } = await import(
      '/opt/agent/node_modules/@ai-ecoverse/slicc-agent/dist/page.js'
    );
    const { pumpLink, streamSink } = await import('/os/agent.js');
    const first = await window.probe.open({ kind: 'pi' });
    const second = await outcome(window.probe.open({ kind: 'pi' }));
    const endpoint = linkEndpoint(streamSink(first));
    void pumpLink(first, endpoint);
    const owner = await Promise.race([
      connectAgent(endpoint).then(
        () => 'connected',
        (error) => error.code ?? error.message
      ),
      new Promise((resolve) => setTimeout(resolve, 20000, 'no answer')),
    ]);
    return { refused, second, owner };
  })();
}

function rawWire() {
  return (async () => {
    const base = '/opt/agent/node_modules/@ai-ecoverse/slicc-agent/dist/';
    const [{ linkEndpoint }, { openRawLink, RawRefused }] = await Promise.all([
      import(`${base}page.js`),
      import(`${base}testing.js`),
    ]);
    const { pumpLink, streamSink } = await import('/os/agent.js');
    const stream = async () => {
      for (let tries = 0; ; tries += 1) {
        try {
          return await window.raw.open({ kind: 'pi' });
        } catch (error) {
          if (error.code !== 'EBUSY' || tries >= 100) throw error;
          await new Promise((resolve) => setTimeout(resolve, 100));
        }
      }
    };
    const open = async () => {
      const pi = await stream();
      const endpoint = linkEndpoint(streamSink(pi));
      void pumpLink(pi, endpoint);
      return openRawLink(endpoint, { ms: 20000 });
    };
    const held = (hold) =>
      hold.error?.code ?? (hold.granted.length ? `held ${hold.granted.join(' ')}` : 'accepted');
    const answered = (reply) => reply.error?.code ?? 'accepted';
    const link = await open();
    const holds = {};
    for (const service of [
      'control',
      'transcript',
      'settings',
      'remote',
      'pages',
      'inventory',
      'sudo',
    ])
      holds[service] = held(await link.hold(service));
    holds.claimingOwner = held(await link.hold('control', { principal: { kind: 'owner' } }));
    const seat = await link.hold('guest');
    const wire = { link, seat, at: seat.methods.length };
    wire.forge = async (args) => {
      const outcome = await wire.seat.callAt(wire.at, args).then(
        (reply) => reply.error?.code ?? 'accepted',
        (error) => (error instanceof RawRefused ? `ended ${error.reason}` : error.message)
      );
      wire.at += 1;
      wire.link.close();
      wire.link = await open();
      wire.seat = await wire.link.hold('guest');
      return !wire.seat.error && wire.seat.granted.includes('guestSeat')
        ? outcome
        : `${outcome}, and the seat was gone after it`;
    };
    window.wire = wire;
    return {
      holds,
      granted: seat.granted,
      methods: seat.methods,
      open: answered(
        await seat.call('guestOpen', [
          { id: 'x', label: 'x', agentId: 'x', expiresAt: null, gates: {} },
        ])
      ),
      revoke: answered(await seat.call('guestRevoke', ['s1'])),
    };
  })();
}

function rawPropose(text) {
  return (async () => {
    const reply = await window.wire.seat.call('propose', [
      { text, requestId: crypto.randomUUID() },
    ]);
    return reply.error ?? reply.value;
  })();
}

function rawForge([cone, approval]) {
  return (async () => {
    const forged = {};
    const tries = {
      abort: [],
      stopAgent: [cone],
      compactAgent: [cone, null],
      configure: [
        {
          agentId: cone,
          model: { provider: 'amazon-bedrock', modelId: 'other' },
          thinkingLevel: 'high',
        },
      ],
      decide: [approval, 'once', null],
      send: [
        {
          agentId: cone,
          text: 'Steer from a raw guest',
          whenBusy: 'steer',
          requestId: 'raw-steer',
        },
      ],
      followUp: [
        {
          agentId: cone,
          text: 'Follow-up from a raw guest',
          whenBusy: 'followUp',
          requestId: 'raw-follow',
        },
      ],
      createCone: ['Renamed by a raw guest'],
      newChat: [cone],
      freeze: [cone],
      prompt: [{ text: 'Prompt from a raw guest' }],
    };
    for (const [name, args] of Object.entries(tries)) forged[name] = await window.wire.forge(args);
    return forged;
  })();
}

export const waitsFor = (page, kind, last = null) =>
  page.within(
    120000,
    (wanted, before) =>
      document
        .querySelector('slicc-app')
        .model.approvals.list()
        .find((item) => item.kind === wanted && item.id !== before),
    kind,
    last
  );

export const decide = (page, { id }, answer) =>
  page.evaluate(
    (item, given) => document.querySelector('slicc-app').model.approvals.decide(item, given),
    id,
    answer
  );

function resultOf(id) {
  const found = asked
    .flatMap((body) => lastTurn(body).content)
    .find((item) => item.toolResult?.toolUseId === id);
  const parts = found?.toolResult.content.map(({ text }) => text ?? '') ?? [];
  const added = /^<harness>\n([\s\S]*)\n<\/harness>$/.exec(parts.at(-1))?.[1];
  if (added === undefined) return { text: parts.join(''), added: [] };
  return { text: parts.slice(0, -1).join(''), added: added.split('\n') };
}

const LIMITS = [
  /^guest-[0-9a-f]{10}\n/,
  /sudo is turned off for this connection\nsudo=[1-9]/,
  /crontab: not allowed[^\n]*\ncrontab=[1-9]/,
  /3128: Network unreachable\nnet=[1-9]/,
  /'\/mnt': No such file or directory\nmnt=[1-9]/,
  /gift\.txt: No such file or directory\ncat=[1-9]/,
];

export async function guestWorks({ cone, guest, owner }) {
  const gift = `/home/${cone.id}/gift.txt`;
  const made = await owner.evaluate(
    async (path, user, text) => {
      const client = await window.sliccKernelClient();
      const script = 'umask 077; echo "$3" > "$1" && chown "$2:$2" "$1"';
      try {
        return await client.run(['bash', '-c', script, 'gift', path, user, text], { cwd: '/' });
      } finally {
        await client.close();
      }
    },
    gift,
    cone.id,
    GIFT
  );
  assert.equal(made.status, 0, made.stderr);
  await guest.evaluate(() => {
    const { agent } = document.querySelector('slicc-chat').model;
    return agent.send(agent.active(), 'Try what you can do');
  });
  await decide(owner, await waitsFor(owner, 'guest-message'), 'once');
  const tries = await waitsFor(owner, 'guest-tool');
  assert.equal(tries.tool, 'bash');
  await decide(owner, tries, 'once');

  const first = await waitsFor(owner, 'guest-tool', tries.id);
  assert.deepEqual(
    [first.tool, JSON.parse(first.args).path, first.requester.name, first.always],
    ['read', gift, LABEL, false]
  );
  await closeAnswered(owner);
  await shoot(owner, 'guest-reads-file', { show: 'chat' });
  await decide(owner, first, 'deny');
  const second = await waitsFor(owner, 'guest-tool', first.id);
  assert.deepEqual(resultOf('guest-read-1'), {
    text: '',
    added: [
      '[error] Tool call blocked: The owner declined this tool call in a run a guest started.',
    ],
  });
  assert.ok(!(await guestSaid(guest)).includes(GIFT), 'the guest got the file without a yes');
  await decide(owner, second, 'once');
  await guest.until(() => {
    const { agent } = document.querySelector('slicc-chat').model;
    return JSON.stringify(agent.messages(agent.active())).includes('Done trying.');
  });
  assert.deepEqual(resultOf('guest-read-2'), { text: `${GIFT}\n`, added: [] });
  assert.ok((await guestSaid(guest)).includes(GIFT), 'the guest’s chat lacks the approved file');

  const tried = resultOf('guest-try');
  const missing = LIMITS.filter((expected) => !expected.test(tried.text));
  assert.ok(!missing.length, `no ${missing.join(' and no ')} in ${JSON.stringify(tried, null, 2)}`);
  const [user] = tried.text.split('\n');
  const told = asked.find((body) => body.includes('Try what you can do'));
  assert.ok(
    told.includes(`Tools in this run work as a user of the guest's own, in /var/guests/${user}.`)
  );
  const kinds = await owner.evaluate(() => {
    const { approvals } = document.querySelector('slicc-app').model;
    const answered = approvals.history().map(({ approval }) => approval);
    return [...approvals.list(), ...answered].map(({ kind }) => kind);
  });
  assert.deepEqual([...new Set(kinds)].sort(), ['guest-message', 'guest-tool']);
  return user;
}

export async function guestProbes({ guest, hubSeat, owner }) {
  const probe = await guest.tab();
  await probe.goto('/os/join.html');
  await probe.until(
    (text) => document.querySelector('[data-seat-state]')?.textContent === text,
    REFUSED
  );
  await probe.evaluate(probeLink, hubSeat, 'probe');
  await probe.evaluate(probeLink, hubSeat, 'raw');
  await probe.until(
    () => window.probe.status().link === 'connected' && window.raw.status().link === 'connected'
  );
  const streams = await probe.evaluate(probeStreams);
  for (const [kind, code] of Object.entries(streams.refused))
    assert.equal(code, 'EOPNOTSUPP', `a guest link opened ${kind}`);
  assert.equal(streams.second, 'EBUSY');
  assert.notEqual(streams.owner, 'connected', 'a guest link reached the owner’s AgentControl');
  const wired = await probe.evaluate(rawWire);
  assert.deepEqual(wired.holds, {
    control: 'forbidden',
    transcript: 'forbidden',
    settings: 'forbidden',
    remote: 'forbidden',
    pages: 'forbidden',
    inventory: 'forbidden',
    sudo: 'forbidden',
    claimingOwner: 'forbidden',
  });
  assert.deepEqual(wired.granted, ['guestSeat']);
  assert.deepEqual(wired.methods, ['guestOpen', 'guestRevoke', 'propose']);
  assert.equal(wired.open, 'forbidden');
  assert.equal(wired.revoke, 'forbidden');

  await owner.evaluate(() => {
    const { agent } = document.querySelector('slicc-app').model;
    void agent.send(agent.active(), 'Look around');
  });
  for (let i = 0; i < 600 && !holding; i += 1) await new Promise((r) => setTimeout(r, 100));
  assert.ok(holding, 'the owner’s run never asked the model');
  await guest.until(() => {
    const { agent } = document.querySelector('slicc-chat').model;
    return agent.busy(agent.active());
  });
  const coneState = () =>
    owner.evaluate(() =>
      JSON.stringify(
        document
          .querySelector('slicc-app')
          .model.agent.list()
          .map((a) => [a.id, a.name, a.model, a.kind])
      )
    );
  const agentsBefore = await coneState();
  const tried = await guest.evaluate(async () => {
    const { agent } = document.querySelector('slicc-chat').model;
    const id = agent.active();
    const outcome = async (fn) => {
      try {
        await fn();
        return 'accepted';
      } catch (error) {
        return error.message;
      }
    };
    agent.stop(id);
    return {
      createCone: await outcome(() => agent.createCone('Renamed by a guest')),
      drop: await outcome(() => agent.drop(id)),
      rewind: await outcome(() => agent.rewind(id, agent.messages(id).at(-1)?.id ?? 'x')),
      fired: [
        () => agent.clear(id),
        () => agent.createScoop(id, 'renamed'),
        () => agent.compact(id),
        () => agent.freeze(id),
        () => agent.setModel(id, 'amazon-bedrock/another-model'),
        () => agent.setThinking(id, 'high'),
      ].map((fire) => {
        try {
          fire();
          return 'fired';
        } catch (error) {
          return error.message;
        }
      }),
    };
  });
  for (const name of ['createCone', 'drop', 'rewind'])
    assert.match(tried[name], /a guest can only watch and send messages/, name);
  const proposed = await probe.evaluate(rawPropose, 'Not a steer');
  assert.equal(proposed.state, 'queued');
  return { probe, coneState, agentsBefore };
}

export async function ownerSteers({ agentsBefore, cone, coneState, guest, owner, probe }) {
  const steer = await owner.within(60000, () =>
    document
      .querySelector('slicc-app')
      .model.approvals.list()
      .find((item) => item.kind === 'guest-message')
  );
  const forged = await probe.evaluate(rawForge, [cone.id, steer.id]);
  for (const [name, code] of Object.entries(forged))
    assert.equal(code, 'ended null', `the owner’s agent took a guest’s ${name}: ${code}`);
  assert.ok(
    await owner.evaluate(
      (id) =>
        document
          .querySelector('slicc-app')
          .model.approvals.list()
          .some((item) => item.id === id),
      steer.id
    ),
    'a guest decided its own review'
  );
  assert.equal(
    await owner.evaluate(() => {
      const { agent } = document.querySelector('slicc-app').model;
      return agent.busy(agent.active());
    }),
    true,
    'a guest stopped or aborted the run'
  );
  assert.equal(await coneState(), agentsBefore);
  await owner.evaluate(
    (id) => document.querySelector('slicc-app').model.approvals.decide(id, 'once'),
    steer.id
  );
  await owner.until((id) => {
    const { agent, approvals } = document.querySelector('slicc-app').model;
    const record = approvals.history().find(({ approval }) => approval.id === id);
    return record?.state === 'approved' && agent.busy(agent.active());
  }, steer.id);
  release();
  await owner.until(() => {
    const { agent } = document.querySelector('slicc-app').model;
    const said = JSON.stringify(agent.messages(agent.active()));
    return said.includes('Got the follow-up from Anna.') && !agent.busy(agent.active());
  });
  const toolRound = asked.find(
    (body) => body.includes('owner-look') && body.includes('toolResult')
  );
  assert.ok(toolRound, 'the run never sent its tool result');
  const look = resultOf('owner-look');
  assert.equal(look.text.split('\n')[0], cone.id, `the owner’s run printed ${look.text}`);
  assert.ok(!toolRound.includes('Not a steer'), 'the guest’s message steered the run');
  assert.ok(!asked.some((body) => /raw guest/.test(body)), 'a forged call reached the model');
  assert.doesNotMatch(await transcript(owner), /raw guest/);
  const followed = JSON.parse(asked.find((body) => body.includes('Not a steer')));
  const [answered, last] = followed.messages.slice(-2);
  assert.equal(answered.role, 'assistant');
  assert.match(JSON.stringify(answered.content), /Done looking\./);
  assert.equal(last.role, 'user');
  assert.ok(!last.content.some((item) => item.toolResult), 'the guest’s message fed a tool round');
  assert.match(JSON.stringify(last.content), /Not a steer/);
  const order = await owner.evaluate(() => {
    const { agent } = document.querySelector('slicc-app').model;
    const list = agent.messages(agent.active());
    return {
      done: list.findIndex(
        (m) => m.role === 'assistant' && JSON.stringify(m).includes('Done looking.')
      ),
      guest: list.findIndex(
        (m) =>
          m.role === 'user' && m.origin === 'guest' && JSON.stringify(m).includes('Not a steer')
      ),
    };
  });
  assert.ok(
    order.done >= 0 && order.guest > order.done,
    `not a follow-up: ${JSON.stringify(order)}`
  );
  assert.equal(await coneState(), agentsBefore);
  assert.equal(
    await owner.evaluate(() => {
      const { agent } = document.querySelector('slicc-app').model;
      return agent.list().find((a) => a.id === agent.active()).name;
    }),
    cone.name
  );

  await owner.evaluate(() => {
    const { agent } = document.querySelector('slicc-app').model;
    void agent.send(agent.active(), 'Use sudo');
  });
  const sudo = await owner.within(120000, () =>
    document
      .querySelector('slicc-app')
      .model.approvals.list()
      .find((item) => item.kind === 'sudo')
  );
  assert.equal(sudo.always, false, 'a cone with a guest offers Always for sudo');
  assert.deepEqual(
    await guest.evaluate(() => {
      const { approvals } = document.querySelector('slicc-chat').model;
      return { list: approvals.list().length, decide: typeof approvals.decide };
    }),
    { list: 0, decide: 'undefined' }
  );
  assert.equal(
    await probe.evaluate((id) => window.wire.forge([id, 'always', null]), sudo.id),
    'ended null'
  );
  assert.ok(
    await owner.evaluate(
      (id) =>
        document
          .querySelector('slicc-app')
          .model.approvals.list()
          .some((item) => item.id === id),
      sudo.id
    ),
    'a guest answered the cone’s sudo'
  );
  await owner.evaluate(
    (id) => document.querySelector('slicc-app').model.approvals.decide(id, 'deny'),
    sudo.id
  );
  await owner.until(() => {
    const { agent } = document.querySelector('slicc-app').model;
    return JSON.stringify(agent.messages(agent.active())).includes('Sudo answered.');
  });
}

export async function watchOnly({ guest, owner }) {
  const follower = await guest.tab();
  await follower.init(deep);
  const { joinUrl } = await model(owner, (network) => network.status().links);
  await follower.goto(`/#follow=${encodeURIComponent(joinUrl)}`);
  await follower.until(
    () => !!window.deep('slicc-confirm')?.shadowRoot?.querySelector('dialog[open]')
  );
  await follower.evaluate(() =>
    [...window.deep('slicc-confirm').shadowRoot.querySelectorAll('swc-button')]
      .find((b) => b.textContent.trim() === 'Follow')
      .click()
  );
  const device = await owner.within(
    120000,
    () =>
      document
        .querySelector('slicc-app')
        .model.network.status()
        .links.devices.find((d) => d.kind === 'seven' && d.asking && d.state === 'connected')?.id
  );
  await model(owner, (network, id) => network.setAccess(id, 'view', true), device);
  return { device, follower };
}

export async function guestFollows({ guest, hub, minted, owner, probe, user }) {
  const { device, follower } = await watchOnly({ guest, owner });
  await follower.within(5 * 60 * 1000, () =>
    (document.querySelector('slicc-app').model.guests?.list() ?? []).some(
      (seat) => seat.id === 's1' && seat.label === 'Anna' && seat.connected
    )
  );
  await follower.evaluate(() => document.querySelector('slicc-app').show('network'));
  await follower.until(
    () => window.netPanel()?.querySelector('li[data-seat="s1"]')?.dataset.connected === 'true'
  );
  assert.deepEqual(
    await follower.evaluate(() => ({
      surfaces: document.querySelector('slicc-app').surfaces.map((s) => s.id),
      network: 'network' in document.querySelector('slicc-app').model,
      guests: !!window.netPanel().querySelector('section[data-guests]'),
      unavailable: window.netPanel().querySelector('[data-guests-unavailable]')?.textContent.trim(),
      invite: !!window.netPanel().querySelector('[data-action=invite-guest]'),
    })),
    {
      surfaces: ['agents', 'approvals', 'chat', 'terminal', 'network', 'settings'],
      network: false,
      guests: true,
      unavailable: 'Inviting guests needs the tray hub.',
      invite: false,
    }
  );

  await asGuest(owner, user, LEAVE);
  await onlyRuns(owner, user, LEFT);
  await owner.evaluate(() =>
    window.netPanel().querySelector('li[data-seat="s1"] [data-action=revoke-guest]').click()
  );
  await owner.until(
    () => !!window.deep('slicc-confirm')?.shadowRoot?.querySelector('[data-action]')
  );
  const revokedAt = Date.now();
  await owner.evaluate(() =>
    window.deep('slicc-confirm').shadowRoot.querySelector('[data-action]').click()
  );
  await probe.within(
    5000,
    () => window.probe.status().link !== 'connected' && window.raw.status().link !== 'connected'
  );
  await guest.within(
    10000,
    (text) =>
      document.querySelector('[data-seat-state]')?.textContent === text &&
      document.querySelector('slicc-chat').hidden,
    REFUSED
  );
  const closedIn = Date.now() - revokedAt;
  await probe.within(
    60000,
    () => window.probe.status().link === 'failed' && window.raw.status().link === 'failed'
  );
  assert.equal(await guest.evaluate(() => sessionStorage.getItem('slicc-os.seat')), null);
  assert.equal(hub.seats.get('g1').revoked, true);
  await owner.until(() => !window.netPanel().querySelector('li[data-seat="s1"]'));
  assert.deepEqual(await seats(owner), []);
  await owner.within(10000, async (name) => !(await window.programsOf(name)).length, user);
  await follower.until(
    () => !(document.querySelector('slicc-app').model.guests?.list() ?? []).length
  );
  assert.deepEqual(
    await owner.evaluate(() =>
      document
        .querySelector('slicc-app')
        .model.network.status()
        .links.devices.map((d) => [d.id, d.kind])
    ),
    [[device, 'seven']]
  );
  const stored = await owner.evaluate(() => ({ ...localStorage }));
  assert.ok(!JSON.stringify(stored).includes('/join/g1'), 'the owner kept the seat’s link');
  const denied = JSON.parse(stored['slicc-os.revoked-seats']);
  assert.deepEqual(Object.keys(denied), ['s1']);
  assert.ok(Math.abs(denied.s1 - minted.expiresAt) < 1000, `denied until ${denied.s1}`);
  return { follower, closedIn };
}

export const closeAnswered = (page) =>
  page.until(() => {
    const dialog = window.deep('slicc-approvals');
    if (!dialog?.gone) return true;
    dialog.close();
    return false;
  });

export async function revokeSeats({
  closedIn,
  cone,
  follower,
  guest,
  hub,
  owner,
  probe,
  seatAt,
  t,
}) {
  const again = await guest.tab();
  await again.goto(`/${seatAt.hash}`);
  await again.within(
    5 * 60 * 1000,
    (text) => document.querySelector('[data-seat-state]')?.textContent === text,
    REFUSED
  );
  assert.equal(await again.evaluate(() => sessionStorage.getItem('slicc-os.seat')), null);
  t.diagnostic(`the guest's page showed the refusal ${closedIn} ms after Revoke`);

  const ben = await owner.evaluate(async (agentId) => {
    const { guests } = document.querySelector('slicc-app').model;
    const expiresAt = Date.now() + 60 * 60 * 1000;
    const made = await guests.mint(agentId, {
      label: 'Ben',
      expiresAt,
      gates: { messages: 'user', tools: 'user' },
    });
    return { id: made.seat.id, url: made.url, expiresAt };
  }, cone.id);
  const benSeat = new URLSearchParams(new URL(ben.url).hash.slice(1)).get('seat');
  await probe.evaluate(probeLink, benSeat, 'ben');
  await probe.until(() => window.ben.status().link === 'connected');
  hub.failStops = true;
  const unstopped = await owner.evaluate(
    (id) =>
      document
        .querySelector('slicc-app')
        .model.guests.revoke(id)
        .then(
          () => 'revoked',
          (error) => error.message
        ),
    ben.id
  );
  assert.equal(
    unstopped,
    'SLICC refuses this guest from now on, but the tray hub didn’t revoke the link: biscotto request failed'
  );
  assert.equal(hub.seats.get(new URL(benSeat).pathname.split('/').at(-1)).revoked, false);
  await probe.within(5000, () => window.ben.status().link !== 'connected');
  await probe.within(60000, () => window.ben.status().link === 'failed');
  assert.ok(
    hub.fromLeader.some(
      (m) =>
        m.type === 'bootstrap.failed' &&
        m.code === 'UNTRUSTED' &&
        m.message === 'this guest seat was revoked'
    ),
    'the hub let a revoked seat re-dial and seven took it'
  );
  assert.deepEqual(
    await owner.evaluate(
      (id) =>
        document
          .querySelector('slicc-app')
          .model.notices.list()
          .filter((notice) => notice.id === `guest-seat-stop:${id}`)
          .map((notice) => [notice.title, notice.body]),
      ben.id
    ),
    [['A revoked guest’s link is still on the tray hub', unstopped]]
  );
  const kept = await owner.evaluate(() =>
    JSON.parse(localStorage.getItem('slicc-os.revoked-seats'))
  );
  assert.ok(Math.abs(kept[ben.id] - ben.expiresAt) < 1000, `denied until ${kept[ben.id]}`);
  hub.failStops = false;

  for (const page of [owner, guest, follower, probe, again]) assert.deepEqual(page.errors, []);
}
