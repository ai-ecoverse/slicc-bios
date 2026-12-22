import { CONTROL, linkFacade, permitted, record, trayRequests } from '../../src/seed/facade.js';
import { NTFY, NTFY_KEY } from '../../src/seed/ntfy.js';
import { fakeGateway, fakeNtfy } from './fake-ntfy.mjs';
import { bounded, networkOf, ORIGIN, storage, tray } from './full-storage-security-fixture.mjs';

export const SUDO = 27;
export const CONE = {
  pid: 40,
  uid: 1000,
  gid: 1000,
  user: 'cone',
  tag: '{"kind":"agent","agentId":"cone:cone"}',
  groups: [SUDO],
  users: 'enforce',
};
export const SCOOP = { ...CONE, pid: 41, uid: 1001, gid: 1001, user: 'scoop' };
export const ROOT = { pid: 1, uid: 0, gid: 0, user: 'root', groups: [0], users: 'enforce' };

export function trayHub() {
  const requests = [];
  const issued = new Set();
  let made = 0;
  const reply = (status, value) => ({
    status,
    ok: status < 400,
    json: async () => value,
    headers: new Headers(),
  });
  const fetch = async (url, init = {}) => {
    const path = new URL(url).pathname;
    requests.push({ path, body: init.body ? JSON.parse(init.body) : null });
    if (path === '/tray') {
      made += 1;
      const token = `t${made}.controller-secret-${made}`;
      issued.add(token);
      return reply(201, {
        trayId: `t${made}`,
        capabilities: {
          controller: { url: `${ORIGIN}/controller/${token}` },
          join: { url: `${ORIGIN}/join/t${made}` },
          webhook: { url: `${ORIGIN}/webhook/t${made}` },
        },
      });
    }
    const controller = /^\/controller\/(.+)$/.exec(path)?.[1];
    if (controller && issued.has(controller))
      return reply(200, {
        role: 'leader',
        leaderKey: `key-${controller.split('.')[0]}`,
        websocket: { url: `${ORIGIN}/ws` },
      });
    return reply(404, {});
  };
  return { fetch, requests, issued, confirms: (token) => issued.has(token) };
}

export async function gatewayOf(t, hub = trayHub(), { keepalive = 45000 } = {}) {
  const gateway = fakeGateway({ confirm: (token) => hub.confirms(token) });
  const ntfy = await fakeNtfy({ gateway, keepalive });
  t.after(() => ntfy.close());
  const base = `http://127.0.0.1:${ntfy.port}`;
  const fetch = (url, init) =>
    String(url).startsWith(NTFY)
      ? globalThis.fetch(`${base}${String(url).slice(NTFY.length)}`, init)
      : hub.fetch(url, init);
  return { hub, gateway, ntfy, base, fetch };
}

export function sealer({ locked = false } = {}) {
  const records = new Map();
  const seals = [];
  const state = { locked, refuse: null };
  return {
    records,
    seals,
    state,
    forwardEpoch: () => (state.locked ? null : 1),
    async seal(fields) {
      seals.push(fields);
      if (state.refuse) throw state.refuse;
      const placeholder =
        records.get(fields.name)?.placeholder ??
        `fnox_proxy_${(records.size + 1).toString(16).padStart(24, '0')}`;
      records.set(fields.name, { ...fields, placeholder });
      return { name: fields.name, placeholder, state: 'inert' };
    },
  };
}

export const gatewayCalls = (ntfy) =>
  ntfy.requests
    .filter(({ path }) => path.startsWith('/api/'))
    .map(({ method, path }) => `${method} ${path}`);

export async function seven(t, { kept = storage(), shared, lead = true, vault = sealer() } = {}) {
  const net = shared ?? (await gatewayOf(t));
  const made = tray(kept, {
    shared: { fetch: net.fetch, requests: net.hub.requests },
    vault: () => vault,
  });
  if (lead) await made.lead();
  const network = networkOf(made);
  const trays = trayRequests({ tray: made.tray, network, hub: ORIGIN, ask: async () => false });
  const facade = linkFacade({
    check: async (stamp) => permitted(stamp, SUDO),
    leaders: {},
    scrub: async (text) => text,
    trays,
  });
  const ask = async (open, stamp = CONE) => {
    const conn = facade(stamp);
    const answered = new Promise((resolve) => {
      conn.onmessage = (bytes) => {
        if (bytes[0] === CONTROL) resolve(JSON.parse(new TextDecoder().decode(bytes.subarray(5))));
      };
    });
    conn.send(record(CONTROL, JSON.stringify({ v: 1, open: { kind: 'tray', ...open } })));
    return bounded(answered, `the answer to tray ${open.op}`, 10_000);
  };
  return {
    ...net,
    made,
    kept,
    network,
    ask,
    vault,
    home: () => JSON.parse(kept.getItem(NTFY_KEY)),
  };
}

export const opened = (answer) => {
  if (!('opened' in answer)) throw new Error(`the request was refused: ${JSON.stringify(answer)}`);
  return answer.opened;
};

export const hooksOf = (base, token) =>
  globalThis.fetch(`${base}/api/hooks`, { headers: { authorization: `Bearer ${token}` } });
