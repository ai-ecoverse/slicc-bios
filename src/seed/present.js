import { panelCommand } from '@ai-ecoverse/slicc-spectrum/ui';
import { pageFrames } from './frames.js';
import { failedStart } from './refused-start.js';
import { osClient, skew, told } from './tabs.js';
import { OWNER_ACTIONS } from './updates.js';

export function mirrorUpdates(os) {
  const listeners = { items: new Set(), packages: new Set() };
  let items = [];
  let packages = [];
  let ready = true;
  const take = (snapshot) => {
    items = snapshot.items;
    ready = snapshot.ready;
    for (const listener of [...listeners.items]) told('updates', listener, items);
  };
  const listed = (list) => {
    packages = list;
    for (const listener of [...listeners.packages]) told('packages', listener, packages);
  };
  os.on('updates', take);
  os.on('packages', listed);
  void os.call('updates').then(
    (snapshot) => {
      take(snapshot);
      listed(snapshot.packages);
    },
    () => undefined
  );
  return {
    on(type, listener) {
      if (!Object.hasOwn(listeners, type)) return () => undefined;
      listeners[type].add(listener);
      return () => listeners[type].delete(listener);
    },
    list: () => items,
    packages: () => packages,
    ready: () => ready,
    get: (id) => items.find((item) => item.id === id),
    act: (id, action) => os.call('act', id, action),
    actPackage: (id, action) => os.call('actPackage', id, action),
    refreshPackages: () => os.call('refreshPackages'),
  };
}

export const ELSEWHERE = 'Only the tab running SLICC can install a beta or leave one.';

const served = (items) =>
  items.map((item) => ({
    ...item,
    actions: item.actions.filter((action) => !OWNER_ACTIONS.has(action)),
  }));

export function serveUpdates(updates) {
  return {
    handlers: {
      updates: () => ({
        items: served(updates.list()),
        ready: updates.ready(),
        packages: updates.packages(),
      }),
      act: (id, action) => {
        if (OWNER_ACTIONS.has(action)) throw new Error(ELSEWHERE);
        return updates.act(id, action);
      },
      actPackage: (id, action) => updates.actPackage(id, action),
      refreshPackages: () => updates.refreshPackages(),
    },
    forward(os) {
      updates.on('packages', (list) => os.emit('packages', list));
      return updates.on('items', (items) =>
        os.emit('updates', { items: served(items), ready: updates.ready() })
      );
    },
  };
}

const NETWORK = [
  'setTailnet',
  'setExitNode',
  'submitAuthKey',
  'logoutTailnet',
  'check',
  'retryLinks',
  'stopLinks',
  'retryLeader',
  'disconnectLeader',
  'reconnectLeader',
  'forgetLeader',
  'pairComputer',
  'confirmPairing',
  'cancelPairing',
  'mintGuest',
  'revokeGuest',
];

export function serveNetwork(port) {
  return {
    handlers: {
      network: () => port.status(),
      networkCall: (method, ...args) => {
        if (!NETWORK.includes(method) || typeof port[method] !== 'function')
          throw new Error(`the network port has no ${method}`);
        return port[method](...args);
      },
    },
    forward: (os) => port.on('network', (status) => os.emit('network', status)),
  };
}

export function joinTray(agent, own) {
  const status = () => ({ ...agent?.status?.(), ...own.status() });
  return {
    ...own,
    status,
    on(type, listener) {
      const offs = [
        agent?.on?.(type, () => told('tray', listener, status())),
        own.on(type, () => told('tray', listener, status())),
      ];
      return () => {
        for (const off of offs) off?.();
      };
    },
  };
}

export function mirrorNetwork(os, local) {
  const listeners = new Set();
  let current = local.status();
  const take = (status) => {
    current = status;
    for (const listener of [...listeners]) told('network', listener, current);
  };
  os.on('network', take);
  void os.call('network').then(take, () => undefined);
  const mirror = {
    on(type, listener) {
      if (type !== 'network') return () => undefined;
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    status: () => current,
  };
  for (const method of NETWORK.filter((name) => typeof local[name] === 'function')) {
    mirror[method] = (...args) => os.call('networkCall', method, ...args);
  }
  return mirror;
}

export async function biosHash(read) {
  const texts = await Promise.all(['os.js', 'tabs.js', 'present.js', 'switchboard.js'].map(read));
  const bytes = new TextEncoder().encode(texts.join('\0'));
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return [...digest.slice(0, 8)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

function joining(loaded, port) {
  return loaded.connectAgent(port).then(
    (joined) => ({ joined }),
    (failed) => {
      if (!failedStart(failed)) throw failed;
      return { failed };
    }
  );
}

export function present({
  app,
  board,
  tabs,
  base,
  versions,
  chat,
  storage,
  login,
  disk,
  guests = null,
  watch = () => {},
  wrap = (agent) => agent,
  frames = pageFrames,
}) {
  const framed = frames();
  const listeners = new Set();
  let generation = 0;
  let connection = null;
  let page = null;
  let os = null;
  let seen = null;

  async function skewOf(theirs) {
    if (theirs?.bios && versions.bios && theirs.bios !== versions.bios) {
      return (await disk()) === versions.bios ? 'older' : 'newer';
    }
    return skew({ agent: versions.agent }, { agent: theirs?.agent });
  }

  function drop() {
    os?.close();
    os = null;
    void page?.dispose();
    page = null;
    const previous = connection;
    connection = null;
    void previous?.close().catch(() => undefined);
  }

  const options = (model) => ({
    storage,
    login,
    notices: model.notices,
    ...(model.approvals ? { approvals: model.approvals } : {}),
    ...(guests ? { guests: os === null ? guests : guests.through(model.network) } : {}),
    page: { tab: board.id, run: (argv, caller) => panelCommand(app, argv, caller) },
  });

  async function join(owner, owning, mine) {
    const loaded = owner.versions?.agent ? await chat().catch(() => null) : null;
    if (mine !== generation) return null;
    const wanted = [...(loaded ? ['agent'] : []), ...(owning ? [] : ['os'])];
    const ports = await board.ports(wanted);
    if (mine !== generation) {
      ports.agent?.close?.();
      ports.os?.close?.();
      return null;
    }
    drop();
    os = ports.os ? osClient(ports.os) : null;
    let model = { ...base(os), tabs };
    const { joined, failed } = ports.agent ? await joining(loaded, ports.agent) : {};
    if (mine !== generation) {
      void joined?.close().catch(() => undefined);
      return null;
    }
    if (joined) {
      connection = joined;
      if (owning) watch(joined);
      const { page: adapter, ...created } = loaded.createAgentModel(joined, options(model));
      page = adapter ?? null;
      model = {
        ...model,
        ...created,
        agent: wrap(created.agent),
        ...(model.tray ? { tray: joinTray(created.tray, model.tray) } : {}),
      };
    }
    return {
      model: { ...model, sprinkles: framed.port(model.sprinkles) },
      agent: Boolean(joined),
      failed,
    };
  }

  async function attach(owner) {
    const key = JSON.stringify(owner);
    if (key === seen) return;
    seen = key;
    generation += 1;
    const mine = generation;
    if (!owner?.tab) {
      tabs.set({ role: 'connecting', stalled: false });
      return;
    }
    const owning = owner.tab === board.id;
    const skewed = owning ? null : await skewOf(owner.versions);
    if (mine !== generation) return;
    tabs.set({ skew: skewed });
    if (skewed) {
      drop();
      tabs.set({ role: 'follower' });
      return;
    }
    const joined = await join(owner, owning, mine);
    if (!joined) return;
    app.model = joined.model;
    tabs.set({ role: owning ? 'owner' : 'follower' });
    for (const listener of [...listeners]) listener(joined.agent, joined.failed);
  }

  function settle(owner) {
    return attach(owner).catch((error) => {
      console.warn(`this tab did not attach to the tab running SLICC: ${error.message}`);
      for (const listener of [...listeners]) listener(false);
    });
  }

  board.on('owner', (owner) => void settle(owner));
  board.on('stalled', () => {
    if (board.owner()?.tab !== board.id) tabs.set({ stalled: true });
  });
  board.on('unstalled', () => tabs.set({ stalled: false }));

  return {
    attach: () => settle(board.owner()),
    next() {
      return new Promise((resolve, reject) => {
        const done = (agent, failed) => {
          listeners.delete(done);
          if (failed) reject(failed);
          else resolve(agent);
        };
        listeners.add(done);
      });
    },
    connection: () => connection,
  };
}
