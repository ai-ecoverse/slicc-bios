import { DIRECT } from './exits.js';
import { mergeDevices } from './link.js';
import { told } from './tabs.js';
import { EXTENSION_UPDATE_HINT, FORBIDDEN_HEADER } from './transport.js';

export const EXTENSION_URL =
  'https://chromewebstore.google.com/detail/slicc/akjjllgokmbgpbdbmafpiefnhidlmbgf';
const FAILURES = 20;

const ROUTE = {
  extension: 'extension',
  crest: 'crest',
  page: 'page',
};

const WHOLE_WEB = new Set(['extension', 'crest']);

const BASE = {
  extension: () => 'slicc-extension',
  crest: () => 'Sliccy Browser',
  page: () => "this page's own fetch",
};

const STOPPED = {
  extension: () =>
    'slicc-extension stopped answering: check that it is still installed and enabled',
  crest: () =>
    'Sliccy Browser stopped answering: check that Let allowed websites reach any site is on in its DevTools Port settings',
};

function tailnetActions(tailnet) {
  if (!tailnet) return {};
  return {
    setTailnet: (on) => tailnet.setTailnet(on),
    setExitNode: (id) => tailnet.setExitNode(id),
    submitAuthKey: (key) => tailnet.submitAuthKey(key),
    logoutTailnet: () => tailnet.logoutTailnet(),
  };
}

export const EXIT_KEY = 'slicc-os.exit';

export function currentExit(router, tailnet) {
  const carrier = router?.defaultExit();
  if (carrier?.kind === 'link') return { kind: 'link', id: carrier.id.slice(5) };
  if (tailnet?.state !== 'running' || !tailnet.exitNode) return null;
  if (tailnet.autoExitNode) return { kind: 'tailnet', node: 'auto' };
  const node = tailnet.exitNodes?.find((item) => item.name === tailnet.exitNode);
  return { kind: 'tailnet', node: node?.id ?? 'auto' };
}

function leaderActions(leaders, emit) {
  if (!leaders) return {};
  const act = (name) => async (id) => {
    await leaders[name](id);
    emit();
  };
  return {
    retryLeader: act('retry'),
    disconnectLeader: act('disconnect'),
    reconnectLeader: act('reconnect'),
    forgetLeader: act('forget'),
  };
}

const refused = (error) =>
  error instanceof DOMException && ['QuotaExceededError', 'SecurityError'].includes(error.name);

const said = (error) =>
  typeof error?.message === 'string' ? error.message : 'it failed without a message';

const unforgotten = (failures) =>
  new AggregateError(
    failures,
    `${said(failures[0])} SLICC also couldn’t forget that device as the exit for the next load: ${said(failures[1])}`
  );

function exitActions(
  { router, links, tray, guests, pairing, tailnet, storage, linkedFolders },
  emit
) {
  if (!router || !links) return {};
  const remember = (id) => {
    if (id) storage.setItem(EXIT_KEY, id);
    else storage.removeItem(EXIT_KEY);
  };
  const clearTailnet = async () => {
    const status = tailnet?.status();
    if (status?.state === 'running' && status.exitNode) await tailnet.setExitNode(null);
  };
  const saved = storage.getItem(EXIT_KEY);
  if (saved?.startsWith('link:') || saved === DIRECT) router.choose(saved);
  router.onAttach?.(() => {
    let stored = null;
    try {
      stored = storage.getItem(EXIT_KEY);
    } catch (error) {
      router.choose(null);
      if (!refused(error)) throw error;
    }
    router.choose(stored?.startsWith('link:') || stored === DIRECT ? stored : null);
  });
  return {
    async setExit(exit) {
      if (exit?.kind === 'link') {
        const device = links.devices().find((item) => item.id === exit.id);
        if (!device?.exit) throw new Error('That device doesn’t offer to be the exit.');
        await clearTailnet();
        router.choose(`link:${exit.id}`);
        remember(`link:${exit.id}`);
      } else {
        const direct = exit?.kind === 'tailnet' ? null : DIRECT;
        router.choose(direct);
        remember(direct);
        if (exit?.kind === 'tailnet') await tailnet.setExitNode(exit.node);
        else await clearTailnet();
      }
      emit();
    },
    async unlink(id) {
      const failures = [];
      try {
        if (pairing?.known(id)) await pairing.forget(id);
        else if (tray?.known(id)) await tray.forget(id);
        else links.drop(id, 'unlinked');
      } catch (error) {
        failures.push(error);
      }
      if (router.chosen() === `link:${id}`) {
        router.choose(null);
        try {
          remember(null);
        } catch (error) {
          failures.push(error);
        }
      }
      emit();
      if (failures.length === 1) throw failures[0];
      if (failures.length) throw unforgotten(failures);
    },
    ...(linkedFolders
      ? {
          async mountFolder(source) {
            const target = await linkedFolders.mount(source);
            emit();
            return target;
          },
          async ejectFolder(source) {
            await linkedFolders.eject(source);
            emit();
          },
        }
      : {}),
    ...(tray
      ? {
          rotateJoinUrl: async () => {
            const rotated = await tray.rotate();
            emit();
            return rotated;
          },
          retryLinks: async () => {
            tray.stop();
            tray.start();
            pairing?.wake();
          },
          stopLinks: async () => {
            tray.stop();
            emit();
          },
          setRemoteControl: async (id, allowed) => {
            await tray.setControl(id, allowed);
            emit();
          },
          setAccess: async (id, name, allowed) => {
            await tray.setAccess(id, name, allowed);
            emit();
          },
          mintGuest: (draft) => guests.mint(draft),
          revokeGuest: (id) => guests.revoke(id),
        }
      : {}),
    ...(pairing ? pairingActions(pairing, emit, tray) : {}),
  };
}

function pairingActions(pairing, emit, tray) {
  return {
    pairComputer: async (url, options) => {
      await pairing.begin(url, options);
      emit();
    },
    confirmPairing: async () => {
      await pairing.confirm();
      emit();
    },
    cancelPairing: async () => {
      await pairing.cancel();
      emit();
    },
    ...(tray ? {} : { retryLinks: async () => pairing.wake() }),
  };
}

export function distinct(devices) {
  const counts = new Map();
  for (const item of devices) counts.set(item.name, (counts.get(item.name) ?? 0) + 1);
  return devices.map((item) =>
    item.kind === 'seven' && counts.get(item.name) > 1
      ? { ...item, name: `${item.name} · ${item.id.slice(0, 4)}` }
      : item
  );
}

export function createNetwork(choice, options = {}) {
  const now = options.now ?? Date.now;
  const listeners = new Set();
  let failures = [];
  let failing = false;
  const extensionUpdate = choice.kind === 'extension' && choice.credentialed === null;
  const away = () => [...(options.tray?.away() ?? []), ...(options.pairing?.away() ?? [])];

  const status = () => {
    const route = ROUTE[choice.kind];
    const fullWeb = WHOLE_WEB.has(route);
    const stopped = fullWeb && failing;
    const tailnet = options.tailnet?.status();
    const exit = tailnet?.state === 'running' && tailnet.exitNode;
    return {
      ...(exit
        ? {
            route: 'tailnet',
            health: 'ok',
            detail: `This computer's own services still go through ${BASE[choice.kind]()}.`,
          }
        : {
            route,
            health: !fullWeb || extensionUpdate ? 'limited' : failing ? 'failing' : 'ok',
            detail: extensionUpdate
              ? EXTENSION_UPDATE_HINT
              : stopped
                ? STOPPED[choice.kind]()
                : null,
          }),
      failures,
      extensionUrl: EXTENSION_URL,
      ...(options.browser ? { browser: options.browser() } : {}),
      ...(tailnet ? { tailnet } : {}),
      ...linkStatus(),
      ...viaLink(),
      ...(options.leaders ? { leaders: options.leaders.status() } : {}),
    };
  };
  const viaLink = () => {
    const exit = options.router ? currentExit(options.router, null) : null;
    if (exit?.kind !== 'link' || !options.links) return {};
    const { id } = exit;
    const devices = [...options.links.devices(), ...away()];
    const connected = devices.some((item) => item.id === id && item.state === 'connected');
    return { route: 'link', health: connected ? 'ok' : 'failing', detail: null };
  };
  const linkStatus = () => {
    if (!options.links || !options.router) return {};
    const devices = distinct(mergeDevices([...options.links.devices(), ...away()]));
    const exit = currentExit(options.router, options.tailnet?.status());
    const sync = options.tray?.status() ?? {};
    const { joinUrl = null, joinCommand = null, webhookUrl = null, followUrl } = sync;
    const { pairing } = options;
    return {
      exit,
      ...(devices.length || options.tray || pairing
        ? {
            links: {
              ...(options.tray ? { joinUrl, joinCommand } : {}),
              ...(followUrl !== undefined ? { followUrl } : {}),
              devices,
              permission: pairing?.permission() ?? null,
              webhookUrl,
              ...(options.tray ? { sync: sync.state } : {}),
              ...(pairing ? { pairing: pairing.status() } : {}),
            },
          }
        : {}),
    };
  };
  const emit = () => {
    const current = status();
    for (const listener of [...listeners]) told('network', listener, current);
  };

  const transport = {
    ...choice.transport,
    async fetch(request) {
      try {
        const response = await choice.transport.fetch(request);
        if (failing) {
          failing = false;
          emit();
        }
        return response;
      } catch (error) {
        if (!request.signal?.aborted) {
          failures = [{ url: request.url, error: error.message, at: now() }, ...failures].slice(
            0,
            FAILURES
          );
          if (error.detail !== FORBIDDEN_HEADER)
            failing = !extensionUpdate || error.code !== 'EACCES';
          emit();
        }
        throw error;
      }
    },
  };

  const port = {
    on(type, listener) {
      if (type !== 'network') return () => {};
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    status,
    ...tailnetActions(options.tailnet),
    ...leaderActions(options.leaders, () => emit()),
    ...exitActions({ ...options, storage: options.storage ?? globalThis.localStorage }, () =>
      emit()
    ),
    async check() {
      if (options.tailnet?.status().state === 'failed') await options.tailnet.check();
      emit();
    },
  };
  options.tailnet?.on(emit);
  options.links?.on(emit);
  options.tray?.on(emit);
  options.pairing?.on(emit);
  options.leaders?.on(emit);
  (options.events ?? globalThis).addEventListener?.('crestdevtools', emit);
  return { port, transport, credentialed: choice.credentialed ?? null };
}
