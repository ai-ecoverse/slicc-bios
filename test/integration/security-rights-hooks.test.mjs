import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { RIGHTS } from '../../src/seed/rights.js';
import { ready, toolsSettled } from './bios.mjs';
import { launch } from './chrome.mjs';

const chrome = await launch({ timeout: 120000 });
after(() => chrome.close());

const FORBIDDEN = "SLICC doesn't let this user do that";

const COLUMNS = {
  approve: 'sudo',
  'sealed.request': 'vault',
  'sealed.fetch': 'vault',
  'network.transport.fetch': 'http',
  'network.transport.websocket': 'websocket',
  'network.uplink.dial': 'dial',
  'network.uplink.udp': 'udp',
  cdp: 'browser',
  'clipboard.read': 'clipboard',
  'clipboard.write': 'clipboard',
  'requests.handle': 'requests',
  'devices.open': 'devices',
  'facades.link.hook': 'facades',
  processMounts: 'mounts',
};

const ASKED_ELSEWHERE = {
  capture: 'requests.handle',
  listing: 'requests.handle',
  runtimes: 'serveFacade',
};

const NO_PROGRAM_ASKS = [
  'hostfs',
  'network.uplink.resolve',
  'onDenial',
  'onMountPending',
  'requestDirectory',
];

function hooksOf() {
  const found = [];
  const walk = (options, path) => {
    for (const key of Object.keys(options)) {
      const value = options[key];
      if (typeof value === 'function') found.push(`${path}${key}`);
      else if (value && Object.getPrototypeOf(value) === Object.prototype)
        walk(value, `${path}${key}.`);
    }
  };
  walk(window.kernelOptions, '');
  return { hooks: found, kinds: Object.keys(window.kernelOptions.requests.kinds) };
}

async function askedAs(name) {
  const o = window.kernelOptions;
  const { uid, gid } = await window.probeKernel.users.add({ name });
  const stamp = { uid, gid, pid: 7, groups: [27], users: 'enforce' };
  const caller = { ...stamp, ppid: 1, user: name };
  const { signal } = new AbortController();
  const web = { url: 'https://example.test/', method: 'GET', headers: [], signal };
  const linked = () =>
    new Promise((resolve) => {
      const conn = o.facades.link.hook(caller, { name: 'link' });
      conn.onmessage = (bytes) => resolve(new TextDecoder().decode(bytes.subarray(5)));
      const hello = new TextEncoder().encode('{"v":1,"open":{"kind":"tray","op":"status"}}');
      const bytes = new Uint8Array(5 + hello.length);
      bytes[0] = 1;
      new DataView(bytes.buffer).setUint32(1, hello.length);
      bytes.set(hello, 5);
      conn.send(bytes);
    });
  const mount = { op: 'mount', type: 'tmpfs', source: 'none', target: '/tmp', pid: 7 };
  const calls = {
    approve: () => o.approve({ ...caller, argv: ['true'], target: 'root' }, { signal }),
    'sealed.request': () => o.sealed.request({ v: 1, op: 'list', caller }, { signal }),
    'sealed.fetch': () => o.sealed.fetch({ v: 1, ...web, caller }, { signal }),
    'network.transport.fetch': () => o.network.transport.fetch(web, 7, undefined, caller),
    'network.transport.websocket': () =>
      o.network.transport.websocket({ ...web, protocols: [] }, 7, caller),
    'network.uplink.dial': () =>
      o.network.uplink.dial({ network: 'tcp', host: '203.0.113.20', port: 443, signal }, caller),
    'network.uplink.udp': () => o.network.uplink.udp({ family: 4, signal }, caller),
    cdp: () => o.cdp({ stamp: caller }),
    'clipboard.read': () => o.clipboard.read(stamp),
    'clipboard.write': () => o.clipboard.write('text', stamp),
    'requests.handle': () =>
      o.requests.handle({ kind: 'open.url', options: { url: web.url }, stamp, signal }),
    'devices.open': () => o.devices.open({ path: '/dev/ttyUSB0', flags: 0, stamp, signal }),
    'facades.link.hook': linked,
    processMounts: () => o.processMounts({ ...mount, caller }),
  };
  const said = {};
  for (const [hook, call] of Object.entries(calls))
    said[hook] = await Promise.resolve()
      .then(call)
      .then(
        (value) => (value === false ? 'refused' : JSON.stringify(value)),
        (error) => error.message
      );
  return said;
}

const edits = (kinds, verb) =>
  kinds
    .map((kind) => {
      const at = kind.indexOf('.');
      return `${verb} '${kind.slice(at + 1)}' in the line '${kind.slice(0, at)}'`;
    })
    .join(', ');

const mounted = (page, user, tag) =>
  page.evaluate(
    async (user, tag) => {
      const as = { cwd: '/', user, ...(tag ? { tag } : {}) };
      const drive = `/home/${user}/drive`;
      const made = await window.probeKernel.run(['mkdir', drive], as);
      const { status, stderr } = await window.probeKernel.run(
        ['mount', '-t', 'tmpfs', 'none', drive],
        as
      );
      return { made: made.status, status, stderr };
    },
    user,
    tag
  );

test('every hook SLICC gives its kernel has a column in the table of rights and refuses a user without rights, and every page request it answers has a line there', async (t) => {
  const page = await chrome.page(t);
  await page.init(() => {
    window.sliccKernelDebug = true;
    window.sliccCutoverKernel = (create) => async (options) => {
      const { cutover: _cutover, ...given } = options;
      window.kernelOptions = given;
      window.probeKernel = await create(given);
      return window.probeKernel;
    };
    window.sliccCutoverKernel.protocol = 'slicc7-cutover-v0';
  });
  await page.goto('/');
  await ready(page);
  await toolsSettled(page);

  const { hooks, kinds } = await page.evaluate(hooksOf);
  assert.deepEqual(
    hooks.sort(),
    [...Object.keys(COLUMNS), ...NO_PROGRAM_ASKS].sort(),
    'a new hook needs a column in src/seed/rights.js, or a line here why no program asks it'
  );
  assert.deepEqual(
    [...new Set([...Object.values(COLUMNS), ...Object.keys(ASKED_ELSEWHERE)])].sort(),
    Object.keys(RIGHTS.root.may).sort()
  );
  const { requests } = RIGHTS.root.may;
  const fix = 'REQUESTS in src/seed/rights.js lists every page request SLICC answers.';
  const added = kinds.filter((kind) => !requests.includes(kind));
  assert.deepEqual(added, [], `${fix} SLICC refuses the new ones until you ${edits(added, 'add')}`);
  const gone = requests.filter((kind) => !kinds.includes(kind));
  assert.deepEqual(gone, [], `${fix} Nothing answers these any more: ${edits(gone, 'remove')}`);

  const said = await page.evaluate(askedAs, 'guest-rights');
  assert.deepEqual(Object.keys(said), Object.keys(COLUMNS));
  assert.equal(said.processMounts, 'refused');
  for (const [hook, answer] of Object.entries(said))
    if (hook !== 'processMounts') assert.ok(answer.includes(FORBIDDEN), `${hook}: ${answer}`);

  const cone = await mounted(page, 'cone', JSON.stringify({ kind: 'agent', agentId: 'cone:cone' }));
  assert.deepEqual(cone, { made: 0, status: 0, stderr: '' });
  const refused = await mounted(page, 'guest-rights');
  assert.deepEqual([refused.made, refused.status === 0], [0, false]);
  assert.match(refused.stderr, /Operation not permitted/);
});
