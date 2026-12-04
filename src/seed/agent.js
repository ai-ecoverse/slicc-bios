import { mayStart } from './durable.js';
import { apply } from './layer.js';
import { failure } from './link.js';
import { compare } from './packages.js';
import { BIOS } from './site.js';
import { text, versions } from './update.js';
import { kernelSource } from './users.js';
import { takesVault } from './vault.js';

export const deployed = new URL('packages/agent/', BIOS);
const PACKAGE = '@ai-ecoverse/slicc-agent';
export const STARTS_FROM = '8.4.3';
export const folder = 'opt/agent';
const state = 'var/lib/slicc/agent';
const receipt = `${state}/pnpm-lock.yaml`;
export const project = {
  id: 'agent',
  folder,
  state,
  from: deployed,
  primary: PACKAGE,
  workspace: true,
  lock: 'slicc-agent-install',
};
export const modules = new URL(`../${folder}/node_modules/${PACKAGE}/dist/`, import.meta.url);
export const agentWorker = new URL('agent-worker.js', modules);

export async function recorded() {
  const root = await navigator.storage.getDirectory();
  const lock = await text(root, receipt);
  return lock === null ? null : lock + ((await text(root, `${state}/applied.json`)) ?? '');
}

export async function startable() {
  const at = await version();
  return (await recorded()) !== null && at !== null && compare(at, STARTS_FROM) >= 0;
}

export async function version() {
  const root = await navigator.storage.getDirectory();
  return (await versions(root, [PACKAGE], `${folder}/`))[PACKAGE];
}

export function installAgent(start, { from = deployed, read, ...options } = {}) {
  return navigator.locks.request(project.lock, async () =>
    apply(await navigator.storage.getDirectory(), { ...project, from, read }, { start, ...options })
  );
}

let chat = null;
let chatFrom = null;
let run = 0;

export function loadChat({ load = (file) => import(new URL(file, modules)), fresh = false } = {}) {
  if (fresh) {
    run += 1;
    chat = null;
  }
  if (chat) return chat;
  const query = run ? `?run=${run}` : '';
  const from = recorded().catch(() => null);
  const loading = Promise.all([
    load(`page.js${query}`),
    load(`spectrum/index.js${query}`),
    from,
  ]).then(
    ([
      { startAgent, connectAgent, connectGuest, remoteControl, bridgePort, linkEndpoint },
      { createAgentModel },
    ]) => ({
      startAgent,
      connectAgent,
      connectGuest,
      remoteControl,
      bridgePort,
      linkEndpoint,
      createAgentModel,
    })
  );
  chat = loading;
  chatFrom = from;
  loading.catch(() => {
    if (chat !== loading) return;
    chat = null;
    run += 1;
  });
  return loading;
}

export function vaultWorker(create, vault) {
  if (!vault) return create;
  return () => {
    const worker = create();
    const detach = vault.attach(worker);
    return {
      postMessage: (message, transfer) => worker.postMessage(message, transfer),
      terminate() {
        detach();
        worker.terminate();
      },
    };
  };
}

let chatVault = null;

export function useVault(vault) {
  chatVault = vault;
}

async function outdated() {
  return chat !== null && (await chatFrom) !== (await recorded());
}

const JUDGED = '7.17.0';
let running = null;

export function judges() {
  return running !== null && compare(running, JUDGED) >= 0;
}

export const START_HOLD_MS = 60_000;

export function whileStarting(start, { ms = START_HOLD_MS, locks = navigator.locks } = {}) {
  return new Promise((resolve, reject) => {
    locks
      .request(project.lock, () => {
        const starting = Promise.resolve().then(start);
        starting.then(resolve, reject);
        let timer;
        const late = new Promise((done) => {
          timer = setTimeout(done, ms);
        });
        return Promise.race([starting, late])
          .catch(() => undefined)
          .finally(() => clearTimeout(timer));
      })
      .catch(reject);
  });
}

export function watchLoad(create) {
  let fail;
  const failed = new Promise((_, reject) => {
    fail = reject;
  });
  failed.catch(() => undefined);
  return {
    failed,
    create() {
      const worker = create();
      worker.addEventListener('error', (event) => {
        fail(
          new Error(
            event instanceof ErrorEvent
              ? `the agent worker failed before it connected: ${event.message}`
              : "the agent worker didn't load"
          )
        );
      });
      return worker;
    },
  };
}

export function attached(owner, announcing) {
  return Promise.race([announcing, owner.failed]);
}

export async function startChat(kernel, { vault = chatVault, requests, ...options } = {}) {
  running = null;
  const at = await version();
  await mayStart(at, { root: await navigator.storage.getDirectory() });
  const fresh = options.fresh || (await outdated());
  const { startAgent } = await loadChat({ ...options, fresh });
  const takes = vault && takesVault(at);
  const loading = watchLoad(() => new Worker(agentWorker, { type: 'module', name: 'slicc-agent' }));
  const started = await startAgent({
    worker: vaultWorker(loading.create, takes ? vault : null),
    kernel: kernelSource(kernel, requests),
    held: true,
  });
  running = at;
  return Object.assign(started, { failed: loading.failed });
}

export async function restartChat(kernel, running, options = {}) {
  await loadChat({ ...options, fresh: true }).finally(() => running.release());
  return startChat(kernel, options);
}

export function whenIdle(agent) {
  return new Promise((resolve) => {
    let off = () => {};
    const check = () => {
      if (agent.busy(agent.active())) return false;
      off();
      resolve();
      return true;
    };
    if (!check()) off = agent.on('agents', check);
  });
}

export async function remoteAgent(owner, { load = loadChat, cone } = {}) {
  if (!owner) return null;
  const { connectAgent, remoteControl } = await load();
  if (!remoteControl) return null;
  const connection = await connectAgent(await owner.port());
  const options = (device) => ({ ...(cone ? { agent: cone } : {}), ...(device ? { device } : {}) });
  const remote = remoteControl(connection, options());
  const reach = (target) => ({
    prompt: (args) => target.prompt(args),
    watch: (args) => target.watch(args),
    abort: () => target.abort(),
  });
  return {
    ...reach(remote),
    ...(remote.inventory ? { inventory: (args) => remote.inventory(args) } : {}),
    ...(remote.cones
      ? {
          async cones() {
            const listing = await remote.cones();
            const tab = cone?.();
            const shows = Array.isArray(listing?.cones) && listing.cones.some((c) => c?.id === tab);
            return { ...listing, shown: shows ? tab : listing?.shown };
          },
          on: (id) => reach(remoteControl(connection, { agent: () => id })),
        }
      : {}),
    ...(remote.approvals ? { approvals: (args) => remote.approvals(args) } : {}),
    ...(remote.decide
      ? {
          decide: ({ device, ...request }) =>
            remoteControl(connection, options(device)).decide(request),
        }
      : {}),
    close: () => connection.close(),
  };
}

export async function deliverWebhook(owner, name, delivery, { load = loadChat } = {}) {
  if (!owner) throw new Error('the agent is not running');
  const { connectAgent } = await load();
  const connection = await connectAgent(await owner.port());
  try {
    if (typeof connection.webhook !== 'function')
      throw new Error('this slicc-agent takes no webhooks');
    return await connection.webhook(name, delivery);
  } finally {
    connection.close();
  }
}

export const APPROVAL_RUN_NOTICE_MS = 10_000;
export const APPROVAL_RUN_SETTLE_MS = 60_000;

function entryText(entry) {
  const content = entry?.content;
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.map((part) => (typeof part === 'string' ? part : (part?.text ?? ''))).join('\n');
}

function viewHasSudoRunSource(view, source) {
  for (const entry of view?.entries ?? []) {
    const text = entryText(entry);
    if (text.includes('channel="sudo-run"') && text.includes(`source="${source}"`)) return true;
  }
  return false;
}

export function connectionHasSudoRunSource(connection, source) {
  if (!source || !connection) return false;
  if (viewHasSudoRunSource(connection.transcript?.value, source)) return true;
  for (const view of Object.values(connection.views?.value ?? {})) {
    if (viewHasSudoRunSource(view, source)) return true;
  }
  return false;
}

async function waitForSudoRunLick(connection, source, settleMs) {
  if (!(settleMs > 0) || connectionHasSudoRunSource(connection, source)) return;
  const deadline = Date.now() + settleMs;
  while (Date.now() < deadline) {
    if (connectionHasSudoRunSource(connection, source)) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

export async function deliverApprovalRunNotice(
  owner,
  notice,
  { load = loadChat, timeoutMs = APPROVAL_RUN_NOTICE_MS, settleMs = APPROVAL_RUN_SETTLE_MS } = {}
) {
  if (
    globalThis.sliccKernelDebug === true &&
    typeof globalThis.sliccApprovalRunNotice === 'function'
  )
    return globalThis.sliccApprovalRunNotice(notice);
  if (!owner) return { delivered: false, reason: 'the agent is not running' };

  const { connectAgent } = await load();
  const connection = await connectAgent(await owner.port());
  try {
    if (typeof connection.approvalRunNotice !== 'function')
      return { delivered: false, reason: 'this slicc-agent has no approvalRunNotice' };

    let timer = null;
    const told =
      timeoutMs > 0
        ? await Promise.race([
            connection.approvalRunNotice(notice),
            new Promise((resolve) => {
              timer = setTimeout(
                () => resolve({ delivered: false, reason: 'timed out' }),
                timeoutMs
              );
            }),
          ])
        : await connection.approvalRunNotice(notice);
    if (timer !== null) clearTimeout(timer);

    if (told?.delivered && notice?.phase === 'start' && typeof notice.id === 'string' && notice.id)
      await waitForSudoRunLick(connection, notice.id, settleMs);
    return told;
  } finally {
    try {
      connection.close();
    } catch {}
  }
}

export function streamSink(stream) {
  let writes = Promise.resolve();
  return {
    write(chunk) {
      writes = writes.then(() => stream.write(chunk)).catch(() => undefined);
    },
    close() {
      writes = writes.then(() => stream.closeWrite());
    },
  };
}

export async function pumpLink(stream, end) {
  try {
    for (let chunk = await stream.read(); chunk; chunk = await stream.read()) end.receive(chunk);
    end.end();
  } catch (error) {
    end.end(error);
  }
}

export async function bridgeAgent(
  owner,
  stream,
  { readOnly, device, guest, load = loadChat } = {}
) {
  if (!owner) throw failure('EAGAIN: the agent is not running');
  const { bridgePort } = await load();
  if (!bridgePort) throw failure('EOPNOTSUPP: this agent cannot be followed');
  const port = await owner.port({
    readOnly,
    pages: false,
    ...(device ? { device } : {}),
    ...(guest ? { guest: { id: guest.id, label: guest.label } } : {}),
  });
  stream.accepted({});
  await pumpLink(stream, bridgePort(port, streamSink(stream)));
}

async function dial(open, linkEndpoint, connect) {
  const stream = await open({ kind: 'pi' });
  const endpoint = linkEndpoint(streamSink(stream));
  void pumpLink(stream, endpoint);
  return connect(endpoint);
}

export async function followAgent(open, { load = loadChat } = {}) {
  const { connectAgent, linkEndpoint } = await load();
  if (!linkEndpoint) throw failure('EOPNOTSUPP: this agent cannot follow');
  return dial(open, linkEndpoint, connectAgent);
}

export async function followGuest(open, { load = loadChat } = {}) {
  const { connectGuest, linkEndpoint } = await load();
  if (!linkEndpoint || !connectGuest) throw failure('EOPNOTSUPP: this agent has no guest seats');
  return dial(open, linkEndpoint, connectGuest);
}
