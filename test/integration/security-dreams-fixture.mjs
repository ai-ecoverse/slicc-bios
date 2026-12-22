import { attachKernel, createNodeKernel, memoryRoot } from '@ai-ecoverse/slicc-kernel/node';
import { routeSudo } from '../../src/seed/approvals.js';
import { browserHook } from '../../src/seed/cdp.js';
import { clipboardHook } from '../../src/seed/clipboard.js';
import { createExitRouter } from '../../src/seed/exits.js';
import { LINK_PORT, linkFacade, permitted } from '../../src/seed/facade.js';
import { createForwarder } from '../../src/seed/forward.js';
import { createRuntimes, FOLDER, facades, PORTS } from '../../src/seed/runtimes.js';
import { serialPorts } from '../../src/seed/serial.js';
import { agentTag } from '../../src/seed/tags.js';
import { addCone, deviceGroups, kernelSource } from '../../src/seed/users.js';
import { sealedOption } from '../../src/seed/vault.js';
import { bounded } from './full-storage-security-fixture.mjs';
import { sealingVault } from './ntfy-sealed-fixture.mjs';

export const KEY = '0123456789';
export const DREAM = `dream-${KEY}`;
export const AGENT = `dream:${KEY}`;
export const READS = `${AGENT}:reads`;
export const OTHER = 'dream-9876543210';
export const SPEC = { name: DREAM, homeMode: 0o700, umask: 0o002 };

const SUDO = 27;
export const PLACEHOLDER = `fnox_proxy_${'c'.repeat(24)}`;
const encoder = new TextEncoder();

const REACH = `export default async function (ctx) {
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  const asked = async (path, request) => {
    const file = await ctx.open(path, { read: true, write: true });
    await ctx.write(file.fd, request);
    const text = decoder.decode(await ctx.read(file.fd, 65536));
    await file.close();
    return text;
  };
  const sealed = (request) => asked('/dev/sealed', JSON.stringify({ v: 1, ...request }));
  const tries = {
    clipboard: async () => {
      const file = await ctx.open('/dev/clipboard', { read: true });
      return decoder.decode(await ctx.read(file.fd, 100));
    },
    copy: async () => {
      const file = await ctx.open('/dev/clipboard', { write: true });
      await ctx.write(file.fd, 'copied');
      await file.close();
      return 'copied';
    },
    device: async () => {
      const file = await ctx.open('/dev/ttyUSB0', { read: true });
      await file.close();
      return 'opened';
    },
    http: async () => (await ctx.fetch('https://example.test/fetched')).text(),
    proxy: async () => {
      const conn = await ctx.net.connect({ host: '127.0.0.1', port: 3128 });
      const writer = conn.writable.getWriter();
      await writer.write(encoder.encode('GET http://example.test/proxied HTTP/1.0\\r\\nHost: example.test\\r\\n\\r\\n'));
      let text = '';
      for await (const bytes of conn.readable) text += decoder.decode(bytes);
      return text;
    },
    runtime: async () => {
      const conn = await ctx.net.connect({ host: '127.0.0.1', port: ${PORTS.linux} });
      const { value } = await conn.readable.getReader().read();
      return value ? decoder.decode(value) : 'closed';
    },
    browser: async () => (await ctx.fetch('http://127.0.0.1:9222/json/list')).text(),
    link: async () => {
      const conn = await ctx.net.connect({ host: '127.0.0.1', port: ${LINK_PORT} });
      const body = encoder.encode(JSON.stringify({ v: 1, open: { kind: 'tray', op: 'status' } }));
      const bytes = new Uint8Array(5 + body.length);
      bytes[0] = 1;
      new DataView(bytes.buffer).setUint32(1, body.length);
      bytes.set(body, 5);
      const writer = conn.writable.getWriter();
      await writer.write(bytes);
      const { value } = await conn.readable.getReader().read();
      return decoder.decode(value.subarray(5));
    },
    page: () => asked('/dev/embedder', '{"kind":"open.url"}\\n'),
    list: () => sealed({ op: 'list' }),
    oauth: () => sealed({ op: 'capabilities' }),
    named: () => sealed({ op: 'materialize', names: ['TOKEN'], path: '/usr/bin/reach', argv: ['reach'], cwd: '/' }),
    grants: async () => {
      const argv = ['/usr/bin/who'];
      const granted = JSON.parse(await sealed({ op: 'materialize', shellGrants: true, path: argv[0], argv, cwd: '/' }));
      if (granted.error) return granted.error.message;
      const [read, write] = await ctx.pipe();
      const env = { ...ctx.env, TOKEN: '${PLACEHOLDER}', SLICC_SEALED_TICKET: granted.ticket };
      const child = await ctx.spawn({ argv, env, stdout: write });
      await ctx.close(write);
      const out = decoder.decode(await ctx.read(read, 1000));
      const { status } = await ctx.wait(child.pid);
      return { real: granted.real, status, out };
    },
    credential: async () => {
      const headers = { authorization: 'Bearer ${PLACEHOLDER}' };
      return (await ctx.fetch('https://api.example.test/', { headers })).text();
    },
  };
  const out = {};
  for (const [name, attempt] of Object.entries(tries))
    out[name] = await attempt().catch((error) => String(error?.cause?.message ?? error?.message ?? error));
  await ctx.write(1, JSON.stringify(out));
  return 0;
}
`;

const WHO = `export default async function (ctx) {
  await ctx.write(1, [ctx.env.USER, ctx.env.TOKEN].filter(Boolean).join(' '));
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

export function linkedExit() {
  const used = [];
  return {
    used,
    id: 'link:probe',
    kind: 'link',
    automatic: true,
    active: () => true,
    offersDefault: () => true,
    claims: () => false,
    knows: () => null,
    prefixes: () => [],
    caps: () => ['http'],
    fetch: async ({ url }) => {
      used.push(url);
      return answer(url, 'through the exit');
    },
  };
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
  return runtimes;
}

function devices() {
  const still = { watch: () => () => {} };
  const streams = () => ({
    readable: new ReadableStream(),
    writable: new WritableStream(),
    control: () => ({}),
  });
  return serialPorts({
    create: () => ({
      kinds: {},
      prompts: {},
      ports: still,
      devices: { usb: still, hid: still, ble: still, midi: still, open: streams },
    }),
    switches: { add: () => ({ on: () => true }) },
    clicks: {},
    live: {},
  }).devices;
}

function credentials(sealing) {
  sealing.records.set('TOKEN', {
    name: 'TOKEN',
    value: 'synthetic-value',
    uids: [1000],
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

export async function kernelOf(t, { users = 'enforce' } = {}) {
  const asked = [];
  const pages = [];
  const copied = [];
  const sent = [];
  const root = memoryRoot();
  const exits = createExitRouter();
  const base = {
    traits: { redirectPolicy: true, encodedBodies: false },
    fetch: async ({ url }) => {
      sent.push(url);
      return answer(url, 'from the web');
    },
  };
  const sealing = sealingVault(t);
  await sealing.welcome();
  const approve = async (req) => {
    asked.push(req);
    return 'once';
  };
  const kernel = await createNodeKernel({
    root,
    users,
    approve: routeSudo({ agent: () => ({ approve }), judges: () => true, fallback: approve }),
    clipboard: clipboardHook(() => ({
      readText: async () => 'on the clipboard',
      writeText: async (text) => void copied.push(text),
    })),
    devices: devices(),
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
    network: { transport: exits.transport(base), uplink: exits.uplink },
    ...sealedOption('1.208.1', sealing.vault, {
      forwardVersion: 1,
      fetch: credentials(sealing),
    }),
  });
  t.after(() => kernel.terminate());
  if (users !== 'off') {
    await addCone(kernel);
    await deviceGroups(kernel);
    await kernel.devices.add({ path: '/dev/ttyUSB0', group: 'dialout', mode: 0o660 });
  }
  exits.attach(kernel);
  const runtimes = await linuxRuntime(kernel, root);
  const commands = { reach: REACH, who: WHO };
  await kernel.writeFile(
    '/node_modules/dream-probe/package.json',
    JSON.stringify({
      slicc: {
        commands: Object.fromEntries(
          Object.keys(commands).map((name) => [name, { abi: 'js', module: `${name}.mjs` }])
        ),
      },
    })
  );
  for (const [name, source] of Object.entries(commands))
    await kernel.writeFile(`/node_modules/dream-probe/${name}.mjs`, source);
  const requests = {
    kinds: { 'open.url': {} },
    handle: async ({ stamp }) => {
      pages.push(stamp);
      return 'opened a page';
    },
  };
  const source = kernelSource(kernel, requests);
  const client = async (user, agentId) => attachKernel(await source.connect({ user, agentId }));
  const tagged = async (user, agentId) =>
    attachKernel(await kernel.connect({ user, tag: agentTag(agentId) }));
  const plain = async (user) => attachKernel(await kernel.connect({ user }));
  const run = (on, argv, what = argv.join(' ')) =>
    bounded(on.run(argv, { cwd: '/' }), what, 30_000);
  const boot = () => deviceGroups(kernel);
  const seen = { asked, pages, copied, sent };
  return { kernel, source, client, tagged, plain, run, ...seen, sealing, boot, exits, runtimes };
}

export async function groupsOf(kernel, user) {
  return (await kernel.groups.list())
    .filter(({ members }) => members.includes(user))
    .map(({ name }) => name)
    .sort();
}
