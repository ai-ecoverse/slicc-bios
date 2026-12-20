import assert from 'node:assert/strict';
import { after } from 'node:test';
import { download } from '../../node_modules/@ai-ecoverse/slicc-shared-web/harness/cdn.mjs';
import {
  actPackage,
  agentState,
  agentUp,
  connectAccount,
  connected,
  listsAccount,
  ready,
  run,
  screen,
} from './bios.mjs';
import { launch } from './chrome.mjs';
import { model, startHub } from './fake-hub.mjs';
import { eventFrame, fakeLlm } from './fake-llm.mjs';
import { PEER_TRACE, peerTrace } from './peer-trace.mjs';

const KEY = 'dummy-bedrock-key-0000';
const BEDROCK = 'https://bedrock-runtime.us-west-2.amazonaws.com/';
const STEP = 3 * 60 * 1000;
const ROUNDS = 150;
const HANG = 20000;
const answer = Buffer.concat([
  eventFrame('messageStart', { role: 'assistant' }),
  eventFrame('contentBlockDelta', { contentBlockIndex: 0, delta: { text: 'Hello from ' } }),
  eventFrame('contentBlockDelta', { contentBlockIndex: 0, delta: { text: 'the leader.' } }),
  eventFrame('contentBlockStop', { contentBlockIndex: 0 }),
  eventFrame('messageStop', { stopReason: 'end_turn' }),
  eventFrame('metadata', {
    usage: { inputTokens: 3, outputTokens: 5, totalTokens: 8 },
    metrics: { latencyMs: 1 },
  }),
]);

const PROBE = `() => {
  const log = (globalThis.probeTrace = []);
  const note = (text) => {
    log.push(Date.now() + ' ' + text);
    if (log.length > 8000) log.splice(0, 2000);
  };
  const decoder = new TextDecoder();
  const view = (data) =>
    data instanceof ArrayBuffer
      ? new Uint8Array(data)
      : ArrayBuffer.isView(data)
        ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
        : null;
  const NAMES = ['', 'OPEN', 'OPENED', 'DATA', 'END', 'RESET', 'CREDIT'];
  const linked = (data) => {
    const bytes = view(data);
    if (!bytes || bytes.length < 5 || bytes[0] < 1 || bytes[0] > 6 || bytes[0] === 3 || bytes[0] === 6) return null;
    const id = new DataView(bytes.buffer, bytes.byteOffset).getUint32(1);
    let what = '';
    if (bytes[0] === 1) {
      try {
        const meta = JSON.parse(decoder.decode(bytes.subarray(5)));
        what = meta.kind + '/' + (meta.op ?? '');
      } catch {}
    }
    if (bytes[0] === 5) what = decoder.decode(bytes.subarray(5, 70));
    return NAMES[bytes[0]] + ' ' + id + ' ' + what;
  };
  const watch = (channel, how) => {
    if (channel.label !== 'slicc.link.v1.stream') return channel;
    const name = how + '#' + channel.id;
    note(name + ' ' + channel.readyState);
    channel.addEventListener('open', () => note(name + ' open'));
    channel.addEventListener('close', () => note(name + ' close'));
    channel.addEventListener('message', ({ data }) => {
      const seen = linked(data);
      if (seen) note(name + ' got ' + seen);
    });
    return channel;
  };
  const send = RTCDataChannel.prototype.send;
  RTCDataChannel.prototype.send = function (data) {
    if (this.label === 'slicc.link.v1.stream') {
      const seen = linked(data);
      if (seen) note('sent#' + this.id + ' ' + this.readyState + ' ' + seen);
    }
    return send.call(this, data);
  };
  const create = RTCPeerConnection.prototype.createDataChannel;
  RTCPeerConnection.prototype.createDataChannel = function (...args) {
    return watch(create.apply(this, args), 'created');
  };
  const listen = RTCPeerConnection.prototype.addEventListener;
  RTCPeerConnection.prototype.addEventListener = function (type, listener, options) {
    if (type !== 'datachannel') return listen.call(this, type, listener, options);
    return listen.call(this, type, (event) => {
      watch(event.channel, 'announced');
      return listener.call(this, event);
    }, options);
  };
  const record = (data) => {
    if (!data || typeof data !== 'object') return null;
    if (data.facadeOpen) return 'facade asked ' + (data.facadeOpen.name ?? '');
    if (data.open === true && Object.keys(data).length === 1) return 'facade open';
    if ('close' in data && Object.keys(data).length === 1) return 'facade close ' + data.close;
    if (data.op === 'redact' && Array.isArray(data.texts) && 'id' in data && !('hits' in data)) return 'redact asked ' + data.id;
    if (data.op === 'redact' && 'hits' in data) return 'redact answered ' + data.id;
    if (data.op === 'welcome' && data.role === 'agent') return 'vault agent welcome';
    if ('error' in data && typeof data.id === 'number' && data.error?.code) return 'answer ' + data.id + ' error ' + data.error.code;
    const bytes = data.b instanceof Uint8Array ? data.b : null;
    if (!bytes || bytes.length < 5 || bytes[0] !== 1) return null;
    try {
      const body = JSON.parse(decoder.decode(bytes.subarray(5)));
      return 'facade control ' + Object.keys(body).join(',') + (body.open ? ' ' + body.open.kind + '/' + body.open.op : '') + (typeof body.reset === 'string' ? ' ' + body.reset.slice(0, 90) : '');
    } catch {
      return null;
    }
  };
  const post = MessagePort.prototype.postMessage;
  MessagePort.prototype.postMessage = function (message, ...rest) {
    const seen = record(message);
    if (seen) note('out ' + seen);
    return post.call(this, message, ...rest);
  };
  const wrapped = new WeakMap();
  const add = MessagePort.prototype.addEventListener;
  const remove = MessagePort.prototype.removeEventListener;
  MessagePort.prototype.addEventListener = function (type, listener, options) {
    if (type !== 'message' || typeof listener !== 'function') return add.call(this, type, listener, options);
    let tap = wrapped.get(listener);
    if (!tap) {
      tap = function (event) {
        const seen = record(event.data);
        if (seen) note('in ' + seen);
        return listener.call(this, event);
      };
      wrapped.set(listener, tap);
    }
    return add.call(this, type, tap, options);
  };
  MessagePort.prototype.removeEventListener = function (type, listener, options) {
    return remove.call(this, type, wrapped.get(listener) ?? listener, options);
  };
  for (const Type of [MessagePort, Worker]) {
    const handler = Object.getOwnPropertyDescriptor(Type.prototype, 'onmessage');
    Object.defineProperty(Type.prototype, 'onmessage', {
      configurable: true,
      enumerable: handler.enumerable,
      get() {
        return handler.get.call(this);
      },
      set(fn) {
        handler.set.call(this, typeof fn === 'function' ? function (event) {
          const seen = record(event.data);
          if (seen) note('in ' + seen);
          return fn.call(this, event);
        } : fn);
      },
    });
  }
  const added = EventTarget.prototype.addEventListener;
  Worker.prototype.addEventListener = function (type, listener, options) {
    if (type !== 'message' || typeof listener !== 'function') return added.call(this, type, listener, options);
    return added.call(this, type, function (event) {
      const seen = record(event.data);
      if (seen) note('in ' + seen);
      return listener.call(this, event);
    }, options);
  };
}`;

const leaders = await launch({ intercept: [], agent: true, timeout: 60000 });
const followers = await launch({ timeout: 60000 });
const asked = [];
const vaulted = [];
const keep = followers.vault.log.push.bind(followers.vault.log);
followers.vault.log.push = (...items) => {
  for (const item of items) vaulted.push({ at: Date.now(), ...item });
  return keep(...items);
};
const llm = await fakeLlm(leaders.cdp, {
  hosts: [BEDROCK, 'https://registry.npmjs.org/'],
  answer: async (request, body) => {
    if (request.url.startsWith('https://registry.npmjs.org/')) {
      const type = request.url.endsWith('.tgz') ? 'application/octet-stream' : 'application/json';
      return { status: 200, headers: [['content-type', type]], body: await download(request.url) };
    }
    if (!request.url.startsWith(BEDROCK))
      return { status: 404, headers: [], body: Buffer.alloc(0) };
    const markers = [...body.toString().matchAll(/marker-(\d+)/g)].map((found) => Number(found[1]));
    asked.push({ at: Date.now(), marker: markers.length ? Math.max(...markers) : null });
    return {
      status: 200,
      headers: [['content-type', 'application/vnd.amazon.eventstream']],
      body: answer,
    };
  },
});
const hub = await startHub();
after(async () => {
  hub.close();
  await llm.close();
  await Promise.all([leaders.close(), followers.close()]);
});

async function shell(page) {
  await page.until(() => typeof globalThis.sliccKernelClient === 'function');
  await page.evaluate(async () => {
    globalThis.followClient ??= await globalThis.sliccKernelClient();
  });
}

const begin = (page, command) =>
  page.evaluate((command) => {
    const runs = (globalThis.probeRuns ??= []);
    const at = runs.length;
    const started = Date.now();
    runs.push({ started });
    globalThis.followClient.run(['bash', '-c', command], { cwd: '/' }).then(
      ({ status, stdout, stderr }) => {
        runs[at] = { started, ended: Date.now(), status, out: `${stdout ?? ''}${stderr ?? ''}` };
      },
      (error) => {
        runs[at] = { started, ended: Date.now(), status: -1, out: String(error) };
      }
    );
    return at;
  }, command);

async function kernelRun(page, command) {
  const at = await begin(page, command);
  return page.within(
    STEP,
    (at) => (globalThis.probeRuns[at].ended ? globalThis.probeRuns[at] : null),
    at
  );
}

async function typed(page, command, label) {
  const started = Date.now();
  await run(page, `clear; ${command}; echo "${label}-$((40 + 2)) $?"`);
  const code = await page.within(
    STEP,
    (pattern) => {
      const { dock } = document.querySelector('slicc-app');
      const id = dock.api.panels
        .map((panel) => panel.id)
        .findLast((id) => id.startsWith('terminal:'));
      return new RegExp(pattern).exec(dock.content(id).screen.textContent)?.[1];
    },
    `${label}-42 (\\d+)`
  );
  return { started, ended: Date.now(), status: Number(code), out: await screen(page) };
}

const devices = (page) => model(page, (network) => network.status().links.devices);

async function device(page, ms = 60000) {
  const deadline = Date.now() + ms;
  for (;;) {
    const found = (await devices(page)).find(
      (item) => item.kind === 'cli' && item.mode === 'remote'
    );
    if (found) return found;
    if (Date.now() > deadline)
      throw new Error(`no linked device on the leader: ${JSON.stringify(await devices(page))}`);
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
}

const traced = (page, from, to) =>
  page
    .evaluate(
      ([from, to]) =>
        (globalThis.probeTrace ?? []).filter((line) => {
          const at = Number(line.split(' ')[0]);
          return at >= from && at <= to;
        }),
      [from, to]
    )
    .catch((error) => [`trace failed: ${error.message}`]);

const version = (page) =>
  page.evaluate(
    () => JSON.parse(localStorage.getItem('slicc-os.vault-scrub') ?? '{"version":-1}').version
  );

async function seal(page, name, secret, before) {
  await page.evaluate(
    ([name, secret]) => {
      const was = globalThis.sliccValueEntry;
      globalThis.sliccValueEntry = false;
      const sealing = document.querySelector('slicc-app').model.vault.put(name, secret);
      globalThis.sliccValueEntry = was;
      return sealing;
    },
    [name, secret]
  );
  await page.within(
    60000,
    (before) => {
      const raw = localStorage.getItem('slicc-os.vault-scrub');
      return raw && JSON.parse(raw).needed === true && JSON.parse(raw).version > before;
    },
    before
  );
  return version(page);
}

async function setup(t) {
  const owner = await leaders.page(t);
  await owner.init(PEER_TRACE);
  await owner.init(PROBE);
  const page = await followers.page(t);
  await page.init('() => { globalThis.sliccKernelDebug = true; }');
  await page.init(PEER_TRACE);
  await page.init(PROBE);
  const onHub = async (seven) => {
    await seven.goto('/');
    await ready(seven);
    await seven.evaluate((url) => localStorage.setItem('slicc-os.tray-hub', url), hub.url);
    await seven.reload();
    await ready(seven);
  };
  const install = async () => {
    await onHub(page);
    await page.within(5 * 60 * 1000, () =>
      document
        .querySelector('slicc-app')
        .model.updates.packages()
        .some((item) => item.id === 'slicc' && item.state === 'available')
    );
    return actPackage(page, 'slicc');
  };
  const leading = async () => {
    await onHub(owner);
    await agentUp(owner, { label: 'leader agent' });
  };
  const [installed] = await Promise.all([install(), leading()]);
  assert.equal(installed, 'ok');
  await listsAccount(owner, 'amazon-bedrock');
  await connectAccount(owner, 'amazon-bedrock', KEY);
  await connected(owner, 'amazon-bedrock');
  await shell(page);
  const { joinUrl } = await model(owner, (network) => network.status().links);
  const first = await typed(page, `sudo -u cone slicc '${joinUrl}' prompt "Say hello"`, 'refused');
  assert.equal(first.status, 3, first.out);
  const linked = await device(owner);
  await model(owner, (network, id) => network.setRemoteControl(id, true), linked.id);
  await run(
    page,
    `clear; sudo -u cone slicc '${joinUrl}' watch --json > /tmp/watch.json 2> /tmp/watch.err &`
  );
  await owner.within(STEP, () =>
    document
      .querySelector('slicc-app')
      .model.network.status()
      .links.devices.some((item) => item.controlling === 'watch')
  );
  return { owner, page, joinUrl };
}

async function report(t, { owner, page }, round, how, done) {
  const window = [done.started - 3000, done.ended + 3000];
  const own = asked.filter((item) => item.marker === round);
  return [
    `round ${round} (${how}) exited ${done.status} after ${done.ended - done.started} ms: ${done.out.trim().slice(-400)}`,
    `started ${done.started} ended ${done.ended}`,
    `leader model asked for this round at: ${JSON.stringify(own.map((item) => item.at - done.started))} ms after the start`,
    `follower vault: ${JSON.stringify(vaulted.filter((item) => item.at >= window[0] && item.at <= window[1]))}`,
    'follower trace:',
    ...(await traced(page, ...window)),
    'leader trace:',
    ...(await traced(owner, ...window)),
    await peerTrace({ leader: owner, follower: page }),
    await agentState(owner),
  ].join('\n');
}

export async function probeRounds(t) {
  const seven = await setup(t);
  const { page, joinUrl } = seven;
  let at = await version(page);
  const rounds = [];
  const hangs = [];
  for (let round = 0; round < ROUNDS && hangs.length < 3; round++) {
    const sealed = round % 3 === 0;
    const terminal = round % 2 === 0;
    const secret = `probe-secret-${round}-${Math.random().toString(36).slice(2)}`;
    if (sealed) at = await seal(page, `PROBE_${round}`, secret, at);
    const command = `sudo -u cone slicc '${joinUrl}' prompt "Keep ${sealed ? secret : 'plain'} marker-${round}"`;
    const done = terminal
      ? await typed(page, command, `round${round}`)
      : await kernelRun(page, command);
    const ms = done.ended - done.started;
    const how = `${sealed ? 'after a vault put' : 'plain'}, ${terminal ? 'terminal' : 'kernel client'}`;
    rounds.push({ round, how, ms, status: done.status });
    if (done.status !== 0 || ms > HANG) {
      const text = await report(t, seven, round, how, done);
      t.diagnostic(text);
      hangs.push(text);
    }
  }
  const times = rounds.map((item) => item.ms).sort((a, b) => a - b);
  t.diagnostic(
    `probe rounds ${times.length}: min ${times[0]} median ${times[Math.floor(times.length / 2)]} p90 ${times[Math.floor(times.length * 0.9)]} max ${times.at(-1)}`
  );
  t.diagnostic(`probe rounds: ${JSON.stringify(rounds)}`);
  if (hangs.length) assert.fail(hangs.join('\n\n'));
}
