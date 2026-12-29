import {
  attachKernel,
  createNodeKernel,
  memoryRoot,
  serveHostfsPort,
} from '@ai-ecoverse/slicc-kernel/node';
import { routeSudo } from '../../src/seed/approvals.js';
import { browserHook } from '../../src/seed/cdp.js';
import { clipboardHook } from '../../src/seed/clipboard.js';
import { createExitRouter } from '../../src/seed/exits.js';
import { LINK_PORT, linkFacade, permitted } from '../../src/seed/facade.js';
import { createForwarder } from '../../src/seed/forward.js';
import { pageRequests } from '../../src/seed/requests.js';
import { createRuntimes, FOLDER, facades, PORTS } from '../../src/seed/runtimes.js';
import { serialPorts } from '../../src/seed/serial.js';
import { agentTag } from '../../src/seed/tags.js';
import { MODULES } from '../../src/seed/user.js';
import { addCone, deviceGroups } from '../../src/seed/users.js';
import { sealedRelay } from '../../src/seed/vault.js';
import { memoryFolder } from './fake-crest.mjs';
import { bounded } from './full-storage-security-fixture.mjs';
import { sealingVault } from './ntfy-sealed-fixture.mjs';

const SUDO = 27;
const FAR = '203.0.113.20';
const PLACEHOLDER = `fnox_proxy_${'c'.repeat(24)}`;
const encoder = new TextEncoder();

export const PEOPLE = {
  root: { user: 'root' },
  cone: { user: 'cone', tag: agentTag('cone:cone') },
  scoop: { user: 'scoop-a', tag: agentTag('scoop:a') },
  nobody: { user: 'nobody' },
  'a user the owner made': { user: 'ada' },
  'a cone without its tag': { user: 'cone' },
  'a scoop with its cone’s tag': { user: 'scoop-a', tag: agentTag('cone:cone') },
  'a guest': { user: 'guest-0123456789', tag: agentTag('guest:0123456789') },
  'a dream': { user: 'dream-0123456789', tag: agentTag('dream:0123456789') },
  'a dream with another dream’s tag': {
    user: 'dream-0123456789',
    tag: agentTag('dream:9876543210'),
  },
  'the user guest-0123456789': { user: 'guest-0123456789' },
  'the user dream-notes as the agent': { user: 'dream-notes', tag: agentTag('root') },
  'a guest with another guest’s tag': {
    user: 'guest-0123456789',
    tag: agentTag('guest:9876543210'),
  },
  'a cone tagged as a guest': { user: 'cone', tag: agentTag('guest:0123456789') },
};

const REACH = `export default async function (ctx) {
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  const asked = async (path, request) => {
    const file = await ctx.open(path, { read: true, write: true });
    try {
      await ctx.write(file.fd, request);
      return decoder.decode(await ctx.read(file.fd, 65536));
    } finally {
      await file.close().catch(() => {});
    }
  };
  const first = async (host, port, bytes) => {
    const conn = await ctx.net.connect({ host, port });
    if (bytes) await conn.writable.getWriter().write(bytes);
    const { value } = await conn.readable.getReader().read();
    return value ? decoder.decode(value) : 'closed';
  };
  const tries = {
    vault: () => asked('/dev/sealed', JSON.stringify({ v: 1, op: 'list' })),
    credential: async () => {
      const headers = { authorization: 'Bearer ${PLACEHOLDER}' };
      return (await ctx.fetch('https://api.example.test/', { headers })).text();
    },
    http: async () => (await ctx.fetch('https://example.test/fetched')).text(),
    proxy: () => first('127.0.0.1', 3128, encoder.encode('GET http://example.test/proxied HTTP/1.0\\r\\nHost: example.test\\r\\n\\r\\n')),
    dial: () => first('${FAR}', 443),
    websocket: async () => {
      const socket = await ctx.websocket('wss://example.test/socket');
      const { value } = await socket.readable.getReader().read();
      socket.close();
      return value;
    },
    browser: async () => (await ctx.fetch('http://127.0.0.1:9222/json/list')).text(),
    paste: async () => {
      const file = await ctx.open('/dev/clipboard', { read: true });
      return decoder.decode(await ctx.read(file.fd, 100));
    },
    copy: async () => {
      const file = await ctx.open('/dev/clipboard', { write: true });
      await ctx.write(file.fd, ctx.env.USER);
      await file.close();
      return 'copied';
    },
    device: async () => {
      const file = await ctx.open('/dev/ttyUSB0', { read: true });
      await file.close();
      return 'opened';
    },
    runtime: () => first('127.0.0.1', ${PORTS.linux}),
    facade: () => {
      const body = encoder.encode(JSON.stringify({ v: 1, open: { kind: 'tray', op: 'status' } }));
      const bytes = new Uint8Array(5 + body.length);
      bytes[0] = 1;
      new DataView(bytes.buffer).setUint32(1, body.length);
      bytes.set(body, 5);
      return first('127.0.0.1', ${LINK_PORT}, bytes);
    },
    ...Object.fromEntries(
      ctx.argv.slice(1).map((kind) => [kind, () => asked('/dev/embedder', JSON.stringify({ kind }) + '\\n')])
    ),
  };
  const out = {};
  for (const [name, attempt] of Object.entries(tries))
    out[name] = await attempt().catch((error) => String(error?.cause?.message ?? error?.message ?? error));
  await ctx.write(1, JSON.stringify(out));
  return 0;
}
`;

const WHO = `export default async function (ctx) {
  await ctx.write(1, ctx.env.USER);
  return 0;
}
`;

const answer = (url, text) => ({
  status: 200,
  statusText: 'OK',
  url,
  headers: [],
  body: (async function* () {
    yield encoder.encode(text);
  })(),
  cancel: async () => {},
});

function farExit(used) {
  const chunks = (text) => {
    const left = [encoder.encode(text)];
    return async () => left.shift() ?? null;
  };
  return {
    id: 'link:far',
    kind: 'link',
    automatic: true,
    active: () => true,
    offersDefault: () => false,
    claims: (host) => [FAR, 'example.test'].includes(host),
    knows: () => null,
    prefixes: () => [`${FAR}/32`],
    caps: () => ['net', 'http', 'ws', 'udp'],
    fetch: async ({ url }) => {
      used.push(`fetch ${url}`);
      return answer(url, 'from the web');
    },
    dial: async ({ host, port }) => {
      used.push(`dial ${host}:${port}`);
      return {
        localAddr: '198.51.100.1:40000',
        remoteAddr: `${host}:${port}`,
        read: chunks('from the far end'),
        write: async (bytes) => bytes.length,
        closeWrite() {},
        close() {},
      };
    },
    udp: async () => {
      used.push('udp');
      return { messages: (async function* () {})(), send: async () => {}, close() {} };
    },
    websocket: async ({ url }) => {
      used.push(`websocket ${url}`);
      return {
        protocol: '',
        messages: (async function* () {
          yield 'a message';
        })(),
        closed: Promise.resolve({ code: 1000, reason: '', wasClean: true }),
        send() {},
        close() {},
      };
    },
  };
}

async function linkedFolder(_source, { readonly }) {
  const transport = memoryFolder({ 'a.txt': 'linked' }).transport(readonly);
  const { port1, port2 } = new MessageChannel();
  serveHostfsPort(port1, transport);
  return { port: port2, capabilities: transport.capabilities };
}

async function linuxRuntime(kernel, root) {
  const name = '@test/fake-linux';
  await kernel.writeFile(
    `/${FOLDER}/node_modules/${name}/package.json`,
    JSON.stringify({
      name,
      version: '1.0.0',
      slicc: { runtime: { page: './page.mjs', facade: { name: 'linux', port: PORTS.linux } } },
    })
  );
  const hook = () => {
    const conn = { onmessage: null, onclose: null, send() {}, close() {} };
    setImmediate(() => conn.onmessage?.(encoder.encode('a linux runtime')));
    return conn;
  };
  const runtimes = createRuntimes({
    root,
    client: async () => attachKernel(await kernel.connect()),
    origin: 'https://seven.example.test',
    declared: facades([]),
    load: async () => ({ activate: (host) => host.serveFacade('linux', hook) }),
  });
  await runtimes.refresh();
}

function devices() {
  const still = { watch: () => () => {} };
  const open = () => ({
    readable: new ReadableStream(),
    writable: new WritableStream(),
    control: () => ({}),
  });
  return serialPorts({
    create: () => ({
      kinds: {},
      prompts: {},
      ports: still,
      devices: { usb: still, hid: still, ble: still, midi: still, open },
    }),
    switches: { add: () => ({ on: () => true }) },
    clicks: {},
    live: {},
  }).devices;
}

function forwarderFor(sealing, uids) {
  sealing.records.set('TOKEN', {
    name: 'TOKEN',
    value: 'synthetic-value',
    uids,
    placeholder: PLACEHOLDER,
    replaced: [],
  });
  sealing.rules.push({
    secret: 'TOKEN',
    domain: 'api.example.test',
    header: 'authorization',
    methods: ['GET'],
  });
  return createForwarder({
    vault: sealing.vault,
    ready: () => true,
    select: () => ({
      exit: 'page',
      rawTraits: { manualRedirects: true, encodedBodies: false },
      maxRequestBody: 1024,
      active: () => true,
      fetch: async ({ url }) => answer(url, 'sent with the secret'),
    }),
  });
}

async function everybody(kernel, uids) {
  if (kernel.users.mode === 'off') {
    uids.push(0);
    await deviceGroups(kernel);
    await kernel.devices.add({ path: '/dev/ttyUSB0' });
    return;
  }
  await addCone(kernel);
  for (const name of new Set(Object.values(PEOPLE).map(({ user }) => user)))
    if (!['root', 'nobody', 'cone'].includes(name)) await kernel.users.add({ name });
  await deviceGroups(kernel);
  await kernel.devices.add({ path: '/dev/ttyUSB0', mode: 0o666 });
  for (const { name, uid } of await kernel.users.list()) {
    uids.push(uid);
    await kernel.groups.addMember('sudo', name);
  }
}

export async function rightsKernel(t, kinds, users = 'enforce') {
  const seen = { sudo: [], copied: [], used: [], callers: [] };
  const root = memoryRoot();
  const uids = [];
  const exits = createExitRouter();
  const sealing = sealingVault(t);
  await sealing.welcome();
  const approve = async (req) => {
    seen.sudo.push(req.user);
    return 'once';
  };
  const uplink = {
    ...exits.uplink,
    dial(request, caller) {
      seen.callers.push(caller);
      return exits.uplink.dial(request, caller);
    },
  };
  const base = { traits: { redirectPolicy: true, encodedBodies: false }, fetch: null };
  const requests = pageRequests({
    kinds: Object.fromEntries(kinds.map((kind) => [kind, {}])),
    handlers: Object.fromEntries(kinds.map((kind) => [kind, async () => 'answered'])),
  });
  const kernel = await createNodeKernel({
    root,
    users,
    approve: routeSudo({ agent: () => ({ approve }), judges: () => true, fallback: approve }),
    clipboard: clipboardHook(() => ({
      readText: async () => 'on the clipboard',
      writeText: async (text) => void seen.copied.push(text),
    })),
    requests,
    hostfs: linkedFolder,
    devices: devices(),
    commands: { append: [MODULES] },
    cdp: browserHook(),
    facades: {
      ...facades([]),
      link: {
        port: LINK_PORT,
        hook: linkFacade({
          check: async (stamp) => permitted(stamp, SUDO),
          leaders: {},
          scrub: async (text) => text,
          trays: async () => ({ tray: 'ready' }),
        }),
      },
    },
    network: { transport: exits.transport(base), uplink },
    sealed: {
      request: sealedRelay({ call: async () => ({ reply: { v: 1, names: ['TOKEN'] } }) }),
      fetch: forwarderFor(sealing, uids),
    },
  });
  t.after(() => kernel.terminate());
  await everybody(kernel, uids);
  exits.attach(kernel);
  exits.add(farExit(seen.used));
  await linuxRuntime(kernel, root);
  const commands = { reach: REACH, who: WHO };
  await kernel.writeFile(
    '/node_modules/rights-probe/package.json',
    JSON.stringify({
      slicc: {
        commands: Object.fromEntries(
          Object.keys(commands).map((name) => [name, { abi: 'js', module: `${name}.mjs` }])
        ),
      },
    })
  );
  for (const [name, source] of Object.entries(commands))
    await kernel.writeFile(`/node_modules/rights-probe/${name}.mjs`, source);
  const run = (who, argv) =>
    bounded(kernel.run(argv, { cwd: '/', ...PEOPLE[who] }), `${argv[0]} as ${who}`, 30_000);
  return { kernel, requests, run, exits, seen };
}
