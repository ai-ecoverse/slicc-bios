import audio from '@ai-ecoverse/slicc-audio/page';
import capture from '@ai-ecoverse/slicc-capture/page';
import { create as createDevices } from '@ai-ecoverse/slicc-devices/page';
import * as kernelModule from '@ai-ecoverse/slicc-kernel';
import { createKernelModel } from '@ai-ecoverse/slicc-spectrum/kernel';
import * as spectrumUi from '@ai-ecoverse/slicc-spectrum/ui';
import { sealedLogin, signIn } from './adobe.js';
import {
  attached as agentAttached,
  deployed as agentDeployed,
  judges as agentJudges,
  marksRuns as agentMarksRuns,
  namesGuests as agentNamesGuests,
  project as agentProject,
  startable as agentStartable,
  version as agentVersion,
  bridgeAgent,
  deliverApprovalRunNotice,
  deliverWebhook,
  installAgent,
  loadChat,
  recorded,
  remoteAgent,
  restartChat,
  startChat,
  useVault,
  whenIdle,
  whileStarting,
} from './agent.js';
import { APPROVALS_LAYOUT, hostApprovals, routeSudo } from './approvals.js';
import { createBetas } from './beta.js';
import { createBrowser } from './browser.js';
import { browserControl, browserHosts, linkedBrowsers } from './cdp.js';
import { createCdpIn, SWITCH_KEY, SWITCH_LABEL } from './cdp-in.js';
import { createClicks, withClicks } from './clicks.js';
import { clipboardHook, clipboardWrite } from './clipboard.js';
import { storageCutover } from './cutover.js';
import { denialLog, installCommand, watchProtected } from './denials.js';
import { profileSchema } from './durable.js';
import { createExitRouter } from './exits.js';
import { LINK_PORT, LINK_URL, linkFacade, permitted, trayRequests } from './facade.js';
import { firmware, linkOsRelease, releaseOf } from './firmware.js';
import { certificate, deviceName, dropCertificate, hubClient } from './follow.js';
import { createFollowers } from './followers.js';
import { createForwarder, createScrubForwarder } from './forward.js';
import { fullStorage } from './full.js';
import { guestsAtStart, untilMoved } from './guest-homes.js';
import { clearHandOff } from './handoff.js';
import { guardOf, sweep, watchOpened, watchSignIns } from './held.js';
import { instanceName } from './inventory.js';
import { createJerk } from './jerk.js';
import { change, userRows } from './layer.js';
import { certificateKey, createLeaders, proxyOf } from './leaders.js';
import { facadeLeases } from './lease-facade.js';
import { installLeaseCommand, leaseRequests } from './lease-job.js';
import { GUESTS_MOVE_MS, GUESTS_MOVE_SHOWN } from './limits.js';
import { createLinks, installLocal, labelStore, trustHostKey } from './link.js';
import { createLive } from './live.js';
import { serveLoopback } from './loopback.js';
import { createFolders, KEY, layoutMnt, offTheRecord } from './mounts.js';
import { createNetwork } from './network.js';
import {
  agentInstalling,
  agentRefused,
  createNotices,
  heldAgent,
  holdComposer,
  LAUNCHING,
  MOVING,
  mirrorHold,
  NO_ROOM,
  reportLeft,
  reportRepairs,
  reportStopped,
  START_FAILED,
  startingLine,
  watchWaiting,
} from './notices.js';
import { fileOpens, linkedOpens } from './open-files.js';
import { createPackages, globalDir, loadCatalog, watchShadows, writeListing } from './packages.js';
import { createPairing, PAIRED_CONTROL, takePairing } from './pair.js';
import { seedPnpmConfig } from './pnpm-config.js';
import { createPolicySync, seedPolicies } from './policy.js';
import {
  biosHash,
  mirrorNetwork,
  mirrorUpdates,
  present,
  serveNetwork,
  serveUpdates,
} from './present.js';
import { installProfile, kernelPorts } from './profile.js';
import { PYTHON } from './projects.js';
import { composerCapture } from './recording.js';
import {
  clearRefusal,
  lastFailedStart,
  noteRefusal,
  offerChatOptions,
  refusedBy,
  skipRefusedStart,
  startKey,
  wasRefused,
} from './refused-start.js';
import { createNotes, createReleases } from './releases.js';
import { createRemote } from './remote.js';
import {
  audioPrompts,
  byKind,
  cameraman,
  capturePrompts,
  captures,
  displayer,
  KINDS,
  LINES,
  markCaptured,
  openUrl,
  pageRequests,
  personal,
  plugged,
  shown,
  wrapped,
} from './requests.js';
import { createRelay, guestTransport } from './runtime-net.js';
import {
  createRuntimes,
  installed as installedRuntimes,
  kernelConnect,
  proxyDial,
  MODULES as RUNTIME_MODULES,
  STUBS as RUNTIME_STUBS,
  facades as runtimeFacades,
} from './runtimes.js';
import { createSeats } from './seats.js';
import { entersInFrame, showsSecrets, withSecrets } from './secrets.js';
import { serialPorts } from './serial.js';
import { publicPreviews, serveHubBase } from './serve.js';
import { notSeven, notSevenText, refusesBoot, sevenHost } from './seven-host.js';
import { BIOS, home, sharesOrigin } from './site.js';
import { importSix, retirePreview, said } from './six.js';
import { installPrompts, keepStorage, onSend } from './storage.js';
import { watchStorage } from './storage-loss.js';
import { chosenWorkers, strictNote, strictWorkers } from './strict-workers.js';
import { sudoRules } from './sudo-rules.js';
import { createSupport, offersSupport, supportBase } from './support.js';
import { createSwitches } from './switches.js';
import {
  claim,
  createOs,
  createTabs,
  followKernel,
  giving,
  joinSwitchboard,
  localBoard,
  sayingLate,
  supported,
} from './tabs.js';
import { followerDevice, followerTag, terminalTag } from './tags.js';
import {
  createTailscale,
  installTailscale,
  tailscaleConfig,
  tailscaleVersion,
} from './tailscale.js';
import { createTailscaleNpm } from './tailscale-npm.js';
import { serveTerminal } from './terminal.js';
import { createTools, loadTools, MODULES as TOOLS_MODULES } from './tools.js';
import { pickTransport } from './transport.js';
import { createTray, seatNotices, TRAY_HUB_KEY, trayPort } from './tray.js';
import {
  baseManifest,
  enforced,
  installing,
  kernelFiles,
  kernelRuns,
  PROTECTED,
  protectInstalls,
  protection,
  text,
  update,
  useKernelFiles,
  versions,
  WRITER,
  write,
} from './update.js';
import { bootOpens, count, createUpdates, owners } from './updates.js';
import { createUserPackages, MODULES as USER_MODULES } from './user.js';
import {
  addCone,
  deviceGroups,
  dropProtectedMounts,
  homeSkips,
  kernelSource,
  kernelUsers,
  lockLegacy,
  usersMode,
} from './users.js';
import {
  createVault,
  FNOX_DIR,
  nameSudoGid,
  sealedOption,
  seedFnox,
  sudoGidOf,
  takesVault,
  vaultOrigin,
} from './vault.js';
import { askingFiles, writers } from './writers.js';

if (refusesBoot(location)) {
  notSeven(document, location.origin);
  throw new Error(notSevenText(location.origin));
}

const writing = writers();
await writing.take();

const { attachKernel, createKernel, serveHostfsPort } = kernelModule;
const { confirm, surfaces } = spectrumUi;
const forwardKernel = kernelModule.SEALED_FETCH_VERSION === 1;

markCaptured();
const prompts = installPrompts();
void retirePreview().catch((error) => console.warn(`SLICC 6 preview: ${said(error)}`));
let unoffered = takePairing();

export const layouts = {
  agents: { side: 'left', open: ['tablet', 'desktop'] },
  approvals: APPROVALS_LAYOUT,
  browser: { side: 'right', open: [] },
  changes: { side: 'left', open: [] },
  chat: { side: 'center', open: ['phone', 'tablet', 'desktop'] },
  terminal: { side: 'center', open: ['phone', 'tablet', 'desktop'] },
  files: { side: 'left', open: ['tablet', 'desktop'] },
  freezer: { side: 'left', open: [] },
  memory: { side: 'left', open: [] },
  monitor: { side: 'right', open: [] },
  network: { side: 'right', open: [] },
  'guest-files': { side: 'right', open: [] },
  settings: { side: 'center', open: [] },
  support: { side: 'right', open: [] },
  updates: { side: 'center', open: [] },
};

const KERNEL = '@ai-ecoverse/slicc-kernel';
const STUCK = "Couldn't start the agent. Retry, or reload the page.";

export const hide = ['/.slicc', '/.slicc-unlinked'];

export const skip = [
  '/node_modules',
  '/opt/agent/node_modules',
  '/opt/user/node_modules',
  '/opt/slicc',
  '/home/.local/share/pnpm',
  '/usr/local/share/pnpm',
  '/home/.cache',
  '/root/.cache',
];

export function offered(all) {
  return Object.entries(layouts)
    .filter(([id]) => all.some((item) => item.id === id))
    .map(([id, layout]) => ({
      ...all.find((item) => item.id === id),
      ...layout,
    }));
}

const network = await pickTransport();
const { kind } = network;
const browser = createBrowser(network);
let poke = () => {};
const control = browserControl({
  observe: (connection, options) => {
    poke();
    return browser.observe(connection, options);
  },
  links: () => links,
  before: () => sweep({ hosts: () => browserHosts(), own: location.origin }),
  previews: () => served.bridge(),
});
const protectedHttp = guardOf(location.origin);
const exits = createExitRouter({
  protectedUrl: (url) => protectedHttp.url(url),
  credentialHost: (url) => protectedHttp.credentialHost(url),
});
const tailscale = createTailscale(await tailscaleConfig(), { router: exits });
clearHandOff();
const remote = createRemote({
  control: () => remoteAgent(owner, { cone: () => app.model?.agent?.active?.() }),
  onChange: () => links.changed(),
});
function linkFolders(link) {
  const list = links
    .mounts()
    .filter((entry) => entry.link === link)
    .map(({ source, mount }) => {
      const mounted = folders?.mountedAt(source);
      return {
        name: mount.name,
        source,
        readonly: mount.readonly,
        ...(mounted ? { mounted } : {}),
      };
    });
  return list.length ? { folders: list } : {};
}
const allowedRemotely = (link) =>
  (link.mode === 'local' && !link.paired) || Boolean(tray?.controlAllowed(link.id));
const browserAllowed = (link) =>
  (link.mode === 'local' && !link.paired) || Boolean(tray?.browserAllowed(link.id));
const pairedOnly = (link) => link.paired === true && !tray?.known(link.id);
const live = createLive();
const switches = createSwitches();
const cdpIn = createCdpIn({
  hook: (options) => control.hook(options),
  allowed: browserAllowed,
  pairedOnly,
  on: () => remoteBrowser.on(),
  live,
});
let followers = null;
const kernelPort = kernelPorts({ storage: localStorage, text, write });
const links = createLinks({
  router: exits,
  labels: labelStore(localStorage),
  agent: {
    allowed: allowedRemotely,
    handle: (link, meta, s) => remote.handle(link, meta, s),
    identified: (link) => remote.identified(link),
    refusal: (link) => (pairedOnly(link) ? PAIRED_CONTROL : null),
  },
  sevens: {
    hello: (link) => followers.hello(link),
    accept: (link, meta) => followers.accept(link, meta),
  },
  cdpIn,
  describe: (link) =>
    link.kind === 'seven'
      ? followers.describe(link)
      : link.paired
        ? { kind: 'cli', ...pairing.describe(link), ...linkFolders(link) }
        : {
            kind: 'cli',
            access:
              link.mode === 'local'
                ? { control: true, browser: true, fixed: true }
                : { control: allowedRemotely(link), browser: browserAllowed(link) },
            control:
              link.mode === 'local'
                ? { allowed: true, fixed: true }
                : { allowed: allowedRemotely(link) },
            ...(remote.controlling(link) ? { controlling: remote.controlling(link) } : {}),
            ...linkFolders(link),
          },
  name: instanceName(),
  makePeer: (config) => new RTCPeerConnection(config),
  kernel: () => kernel,
  serveFs: serveHostfsPort,
  onLink: (link, peer) => {
    trustHostKey(kernel, link, peer).catch((error) => console.warn(`link: ${error.message}`));
    if (link.mode === 'local' && link.kind !== 'seven')
      kernelPort.use(root, peer).catch((error) => console.warn(`kernel port: ${error.message}`));
  },
});
const pairing = createPairing({ links });
const hub = sevenHost(location) ? home() : localStorage.getItem(TRAY_HUB_KEY);
const carried = () => [...links.links.values()].map((link) => link.id);
const leaders = createLeaders({
  cert: (hub) => certificate(certificateKey(hub), { live: carried }),
  forget: (hub) => dropCertificate(certificateKey(hub), { live: carried }),
  post: hubClient({
    origin: proxyOf(hub, home()),
    fetch: (...args) => fetch(...args),
  }),
  name: instanceName(),
});
const toAgent = (name, delivery) => deliverWebhook(owner, name, delivery);
const notices = createNotices();
const askLines = (options) =>
  shown(options, { show: confirm, wrap: (element) => wrapped(element, undefined, LINES) }).result;
const seats = createSeats({
  storage: localStorage,
  rules: sudoRules({ kernel: () => kernel, attach: attachKernel }),
  notices,
  ask: askLines,
});
const tray = hub
  ? createTray({
      links,
      origin: hub,
      page: home(),
      onWebhook: toAgent,
      onGuest: (seat, stream) => bridgeAgent(owner, stream, { guest: seat }),
      admitGuest: seats.admit,
      vault: () => vault,
    })
  : null;
const guests = tray && seats.hub(tray.guests);
tray?.on(() => cdpIn.revoked());
followers = tray
  ? createFollowers({
      tray,
      name: deviceName(),
      serve: {
        pi: (link, _meta, stream, access) =>
          bridgeAgent(owner, stream, { readOnly: !access.control, device: link.id }),
        terminal: (link, meta, stream) => followerShell(link, meta, stream),
      },
      onChange: () => links.changed(),
    })
  : null;
const reach = createNetwork(network, {
  browser: control.status,
  tailnet: tailscale.panel,
  router: exits,
  links,
  tray,
  guests,
  pairing,
  leaders,
  linkedFolders: {
    mount: (source) => folders.mountLinked(source),
    eject: (source) => folders.ejectLinked(source),
  },
});
const transport = exits.transport(reach.transport, reach.credentialed);
let policy = null;
const vault = createVault({
  origin: vaultOrigin(),
  transport,
  users: () => kernel?.users?.mode ?? 'off',
  policyReady: () => policy?.ready() === true,
  onRequest: (req, id) => void jerk.handle(req, id),
  onCancelled: (id) => jerk.cancelled(id),
  ask: {
    device: (id) => onDevice(id),
    shows: () => showsSecrets(spectrumUi.approvalKinds, globalThis.sliccSecretApprovals),
  },
  framed: () => entersInFrame(spectrumUi.valueEntry, globalThis.sliccValueEntry),
});
const forwarder = createForwarder({
  vault,
  select: (url, why) =>
    exits.selectCredentialed(url, reach.credentialed, (value) => protectedHttp.url(value), why),
  ready: () => forwardKernel && policy?.ready() === true,
  unready: () => policy?.why() ?? 'policy-syncing',
  paused: () => forwardKernel && policy?.paused() === true,
  policyEpoch: () => policy?.epoch() ?? 0,
  onPolicyChange: (listener) => policy?.onChange(listener) ?? (() => {}),
});
exits.scrubWith(createScrubForwarder({ vault }));
const jerk = createJerk({ links: () => links, vault });
useVault(vault);
const adobe = signIn({
  shared: sharesOrigin(),
  hosted: () => Object.values(browserHosts()).some(Boolean),
});
const login = sealedLogin(adobe, {
  vault,
  takes: () => takesVault(mine.agent),
});
const support = offersSupport(location.origin, localStorage, BIOS)
  ? { support: createSupport({ grant: adobe.grant, base: supportBase(BIOS) }) }
  : {};
document.documentElement.dataset.transport = kind;
const root = await navigator.storage.getDirectory();
const app = document.querySelector('slicc-app');
app.layoutKey = 'slicc-os.layout';
app.surfaces = offered(surfaces);
const read = async (name) => (await text(root, `os/${name}`)) ?? '';
let mine = { bios: await biosHash(read), agent: await agentVersion(), run: 0 };
const tabs = createTabs();
const shared = supported();
const visible = () => document.visibilityState === 'visible';
const stored = watchStorage({ root, install: tabs.reload });
const { usable } = stored;
const board = shared
  ? await sayingLate(joinSwitchboard({ visible: visible(), versions: mine, usable }))
  : localBoard({ versions: mine });
document.addEventListener('visibilitychange', () => board.show(visible()));
const claimed = await claim();
const strictStart = strictNote(localStorage, releaseOf(root, text));
const chooseWorkers = () => strictWorkers(kernelModule, strictStart);
const choosing = claimed.owner ? chooseWorkers() : null;
document.documentElement.dataset.tools = claimed.owner ? 'installing' : 'elsewhere';
const notes = createNotes({ releases: createReleases() });
const launching = claimed.owner && (await agentStartable());
const opens = bootOpens({ owner: claimed.owner, launching, shared });
const updates = createUpdates({ developer: true, notes, opens });
reportRepairs(notices);
reportStopped(notices);
const registration = await navigator.serviceWorker?.getRegistration();
if (registration) watchWaiting({ registration, board, notices, reload: () => location.reload() });
const approvals = hostApprovals({
  kernel: () => kernel,
  deliver: (notice) => deliverApprovalRunNotice(owner, notice),
  nameOf: seats.nameOf,
  marks: agentMarksRuns,
});
const asking = withSecrets(approvals.port, vault.port);
const clicks = createClicks();
const approving = withClicks(asking.port, clicks.port);
function onDevice(device) {
  const name = device && [...links.links.values()].find((link) => link.id === device)?.peer?.name;
  return name ? `on ${name}` : undefined;
}
const guarded = captures({
  agent: () => (globalThis.sliccKernelDebug === true && globalThis.sliccCaptureAgent) || owner,
  on: (what) => capturable[what].on(),
  clicks,
  live,
  where: (stamp) => onDevice(followerDevice(stamp?.tag)),
});
const capturable = Object.fromEntries(
  [
    ['camera', 'Camera'],
    ['microphone', 'Microphone'],
    ['screen', 'Screen'],
  ].map(([key, label]) => [key, switches.add({ key, label, off: () => guarded.off(key) })])
);
const remoteBrowser = switches.add({
  key: SWITCH_KEY,
  label: SWITCH_LABEL,
  off: () => cdpIn.off(),
});
const serial = serialPorts({ create: createDevices, switches, clicks, live });
const served = publicPreviews({
  base: serveHubBase({
    protocol: location.protocol,
    hostname: location.hostname,
    home: home(),
    storage: localStorage,
  }),
  kernel: () => kernel,
  switches,
  live,
  deliver: toAgent,
});
const sweepPreviews = served.start;
const displays = displayer();
const recorder = composerCapture({
  audio: personal(audio, guarded),
  video: personal(capture, guarded, cameraman({ on: guarded.on })),
  still: personal(capture, guarded, displays),
});
const routed = routeSudo({
  agent: () => owner,
  judges: agentJudges,
  namesGuests: agentNamesGuests,
  fallback: approvals.approve,
  where: (req) => onDevice(followerDevice(req.tag)),
});
const sudo = seats.asking(routed);
const mode = usersMode();
protectInstalls(mode !== 'off', mode === 'enforce');
document.documentElement.dataset.users = mode;
const keep = keepStorage({ notices, prompts });
let model = null;
let files = null;
const composer = holdComposer(launching ? LAUNCHING : null);
let presentation = null;
let kernel = null;
let runtimes = null;
const leaseConfig = { module: kernelModule, hub: () => hub, kernel: () => kernel };
const leases = leaseRequests(leaseConfig);
const requests = pageRequests({
  show: confirm,
  handlers: {
    'open.url': openUrl(),
    ...fileOpens(),
    'clipboard.write': clipboardWrite(),
    ...plugged(
      capture,
      capturePrompts,
      byKind({
        'capture.screen': displays,
        'capture.camera': cameraman({ on: guarded.on }),
      }),
      guarded
    ),
    ...plugged(audio, audioPrompts, undefined, guarded),
    ...serial.handlers,
    ...served.handlers,
    ...leases.handlers,
  },
  kinds: { ...KINDS, ...serial.kinds, ...leases.kinds },
});
let folders = null;
let owner = null;
let agent = null;
let startedWith = null;
let owned = new Map();
let serving = null;
let optional = Promise.resolve(null);
let coneIds = null;
let catalogs = null;
let tools = null;
let agentTried;
const triedAgent = new Promise((resolve) => {
  agentTried = resolve;
});
let toolRows = [];
let optionalRows = [];

const listPackages = () => updates.setPackages([...toolRows, ...optionalRows]);

function toolsSettled() {
  return Promise.resolve(tools).then((found) => found?.settled());
}

function startTools() {
  document.documentElement.dataset.tools = 'installing';
  tools = Promise.all([catalogs, loadTools()])
    .then(([catalog, entries]) => {
      const found = createTools({
        root,
        kernel,
        npm: catalog.npm,
        entries,
        hold: triedAgent,
        emit: (list) => {
          toolRows = list;
          listPackages();
        },
      });
      void found.settle().finally(() => {
        document.documentElement.dataset.tools = 'settled';
      });
      return found;
    })
    .catch((error) => {
      console.warn(`SLICC's tools are unavailable: ${error.message}`);
      document.documentElement.dataset.tools = 'settled';
      return null;
    });
  return tools;
}

const start = Object.assign(async () => kernel, { shared: true });
const betas = createBetas({
  root,
  kernel: start,
  updates,
  notices,
  ask: confirm,
  reinstall: offerChat,
  installed: agentVersion,
  from: agentDeployed,
});
const tailscaleNpm = createTailscaleNpm({ updates, root, developer: betas });

function base(os) {
  const network = os ? mirrorNetwork(os, reach.port) : reach.port;
  return {
    ...files,
    agent: browser.stopping(heldAgent(files.agent, os ? mirrorHold(os, tabs) : composer)),
    updates: os ? mirrorUpdates(os) : updates,
    notices,
    approvals: approving,
    live: live.port,
    switches: switches.port,
    capture: recorder,
    network,
    browser: browser.port,
    vault: asking.vault,
    tray: trayPort(network, { name: instanceName() }),
    ...support,
  };
}

export const SKEWED =
  'Another SLICC tab runs a different version, so this tab can’t link slicc. Reload the SLICC tabs, then open the pairing link again.';
export const UNATTACHED =
  'This tab couldn’t reach the tab running SLICC, so it can’t link slicc. Open the pairing link in that tab.';

function pairingTab(failed) {
  const { role, skew } = tabs.state();
  if (claimed.owner || role === 'owner') return 'here';
  if (skew) return SKEWED;
  return role === 'follower' ? 'here' : failed ? UNATTACHED : null;
}

async function offerPairing(failed = false) {
  const text = unoffered;
  const where = pairingTab(failed);
  if (!text || !where) return;
  unoffered = null;
  if (where !== 'here') pairing.refuse(where);
  else
    await app.model.network
      ?.pairComputer?.(text, { arrived: true })
      .catch((error) => console.warn(`pairing: ${error.message}`));
  app.show('network');
}

tabs.on('tabs', () => void offerPairing());
globalThis.addEventListener?.('hashchange', () => {
  unoffered = takePairing() ?? unoffered;
  void offerPairing();
});

async function followerShell(link, meta, stream) {
  const handlers = linkedOpens((asked) => link.offer.session.open(asked));
  const options = { tag: followerTag(link.id), requests: pageRequests({ handlers }) };
  const client = await attachKernel(await kernel.connect(options));
  try {
    await serveTerminal(client, meta, stream);
  } finally {
    await client.close().catch(() => undefined);
  }
}

const give = giving({
  kernel: (from) => kernel.connect({ tag: terminalTag(from), requests: 'attach' }),
  agent: () => owner?.port() ?? null,
  os: () => serving.open(),
});

function announce(agentAt) {
  mine = { ...mine, agent: agentAt, run: mine.run + 1 };
  const attached = presentation.next();
  board.own(give, mine);
  return attached;
}

async function installTailnet(report = () => {}) {
  const track = updates.track('tailscale');
  try {
    const changed = await installTailscale(start, {
      report: (step) => {
        report(step);
        track(step);
      },
    });
    const at = await tailscaleVersion();
    updates.checked(
      'tailscale',
      changed ? { state: 'installed', from: at, to: at } : { from: at, to: at }
    );
    return changed;
  } catch (error) {
    updates.fail('tailscale', error);
    throw error;
  }
}

let refusal = null;

const keyOf = (version) =>
  startKey({
    version: version === undefined ? agentVersion : version,
    recorded,
    schema: async () => profileSchema(await navigator.storage.getDirectory()),
  });

const keyed = (starting) =>
  starting.catch(async (error) => {
    if (refusedBy(error)) error.key = await keyOf().catch(() => null);
    throw error;
  });

const reload = () => location.replace(BIOS);

async function connectOwner() {
  const { connectAgent } = await loadChat();
  return connectAgent(await owner.port());
}

async function started(chat, lock) {
  agentTried();
  notices.remove(START_FAILED);
  if (chat) {
    clearRefusal();
    notices.remove('agent:older');
    startedWith = lock;
    updates.setReady(true);
    void importSix({ root, connect: connectOwner, notices });
    return chat;
  }
  agent = null;
  const refused = refusal;
  refusal = null;
  noteRefusal(refused, refused?.key ?? null);
  if (refused) {
    updates.fail('agent', refused);
    notices.show(agentRefused(refused), reload);
  } else if ((await agentVersion()) === null) updates.setReady(true);
  else updates.fail('agent', Object.assign(new Error('the agent did not start'), { plain: STUCK }));
  return chat;
}

let guestsMoved = null;

async function joined(starting) {
  owner = await starting;
  return agentAttached(owner, announce(await agentVersion()));
}

async function launch() {
  try {
    await toolsSettled();
    await untilMoved(guestsMoved, composer, {
      shown: GUESTS_MOVE_SHOWN,
      most: GUESTS_MOVE_MS,
      line: MOVING,
    });
    const up = await whileStarting(() => keyed(joined(startChat(kernel, { requests }))));
    if (up) return owner;
  } catch (error) {
    refusal = refusedBy(error);
    console.warn(`the agent did not start: ${error.message}`);
  }
  await owner?.release();
  owner = null;
  return null;
}

function startOnce() {
  if (!agent) {
    const lock = recorded();
    const back = updates.get('agent').state === 'installed' ? 'installed' : 'current';
    if (!updates.ready()) updates.set('agent', { state: 'starting' });
    agent = launch().then(async (chat) => {
      if (updates.get('agent').state === 'starting') updates.set('agent', { state: back });
      return started(chat, await lock);
    });
  }
  return agent;
}

async function relaunch(running) {
  try {
    const up = await whileStarting(() => keyed(joined(restartChat(kernel, running, { requests }))));
    if (up) return owner;
  } catch (error) {
    console.warn(`the agent did not restart: ${error.message}`);
    if (error.kept) return { kept: error };
    refusal = refusedBy(error);
  }
  await owner?.release();
  owner = null;
  return null;
}

async function restart() {
  const running = await agent;
  await whenIdle(app.model.agent);
  const lock = recorded();
  const relaunched = relaunch(running);
  agent = relaunched.then(async (restarted) =>
    restarted?.kept ? running : started(restarted, await lock)
  );
  const kept = (await relaunched)?.kept;
  if (kept) {
    updates.fail('agent', kept);
    return;
  }
  if (!(await agent)) {
    if (wasRefused()) return;
    updates.fail(
      'agent',
      Object.assign(new Error('the agent did not restart'), {
        plain: "Couldn't restart the agent. Retry, or reload the page.",
      })
    );
    return;
  }
  const at = await agentVersion();
  updates.checked('agent', { state: 'current', from: at, to: at, actions: [] });
}

const layered = { agent: agentProject };
const UNDOING = { unpin: 'removing', remove: 'removing', retry: 'updating' };
const yours = createUserPackages({
  root,
  kernel: () => kernel,
  projects: layered,
  strict: enforced,
  notices,
});

async function listOwn() {
  const list = [];
  for (const project of Object.values(layered)) list.push(...(await userRows(root, project)));
  list.push(...(await yours.rows()));
  updates.setUserPackages(list);
}

function refuse(list, project) {
  for (const { name, kind, spec, keeps } of list) {
    const what = kind === 'pin' ? 'pin of' : 'addition of';
    const short = name.replace(/^@ai-ecoverse\/(?:slicc-)?/, '');
    notices.show(
      {
        id: `refused:${project.id}:${name}@${spec}`,
        tone: 'warning',
        title: `SLICC undid a change in /${project.folder}`,
        body: `SLICC undid your ${what} ${name} in /${project.folder}: it has to match SLICC's ${short} ${keeps}.`,
        actions: [],
      },
      () => {}
    );
  }
}

async function actOwn(id, action) {
  const which = id.split(':')[1];
  const name = id.slice(`user:${which}:`.length);
  updates.setUserPackages(
    updates
      .userPackages()
      .map((row) =>
        row.id === id ? { ...row, state: UNDOING[action], error: null, actions: [] } : row
      )
  );
  if (which === 'user') {
    await yours.act(name, action);
    await listOwn();
    return;
  }
  try {
    await change(layered[which], action === 'retry' ? null : name);
  } catch (error) {
    if (!error.pending) throw error;
    updates.fail(which, error);
    await listOwn();
    return;
  }
  await offerChat();
}

let installNotice = null;

function agentReport() {
  const track = updates.track('agent');
  const { from } = updates.get('agent');
  return (step) => {
    track(step);
    if (agent !== null || !step.to) return;
    composer.hold(startingLine(from));
    const notice = agentInstalling(from, step.to);
    installNotice = notice.id;
    notices.show(notice, () => app.show('updates'));
  };
}

async function offerChat(options) {
  const { auto } = offerChatOptions(options?.auto);
  try {
    const changed = await betas.apply((source) =>
      installAgent(start, { report: agentReport(), refuse, ...source })
    );
    await listOwn();
    const at = await agentVersion();
    if (at === null) agentTried();
    if (changed)
      updates.checked('agent', {
        state: 'installed',
        from: agent === null ? at : updates.get('agent').from,
        to: at,
      });
    const running = agent && (await agent);
    if (running && (await recorded()) !== startedWith) {
      updates.checked('agent', {
        state: 'ready',
        progress: null,
        to: at,
        actions: ['restart-agent'],
      });
      return;
    }
    if (skipRefusedStart(changed, await keyOf(at), auto)) {
      const failed = lastFailedStart();
      if (failed) updates.fail('agent', failed);
      return;
    }
    if (!changed) updates.checked('agent', {});
    await startOnce();
  } catch (error) {
    updates.fail('agent', error);
    await listOwn();
  } finally {
    agentTried();
    composer.hold(null);
    if (installNotice) notices.remove(installNotice);
    installNotice = null;
  }
}

async function checkPackages(
  ready = () => Promise.resolve(tools).then((found) => found?.settle())
) {
  try {
    const changes = await update(kernel, {
      report: updates.track('bios'),
      ready: () => {
        agentTried();
        return ready();
      },
    });
    for (const id of owned.values()) updates.checked(id);
    if (!changes) {
      updates.checked('bios');
      return;
    }
    const rest = changes.filter(({ name }) => !owned.has(name));
    for (const { name, from, to } of changes.filter(({ name }) => owned.has(name))) {
      updates.set(owned.get(name), { state: 'ready', from, to, actions: ['reload'] });
    }
    updates.checked(
      'bios',
      rest.length
        ? {
            state: 'ready',
            progress: null,
            actions: ['reload'],
            log: rest.map(({ name, from, to }) => `${name} ${from ?? 'new'} → ${to}`).join('\n'),
          }
        : { state: 'current', progress: null }
    );
  } catch (error) {
    updates.fail('bios', error);
  }
}

async function updateTailnet() {
  if (tailscale.panel.status().state !== 'running') return;
  const changed = await installTailnet().catch(() => false);
  if (changed) updates.set('tailscale', { state: 'ready', actions: ['reload'] });
}

async function check() {
  await notes.prepare(updates);
  const settling = Promise.resolve(tools)
    .then((found) => found?.settle())
    .catch(() => undefined);
  await checkPackages(() => settling);
  await yours.tidy().catch((error) => console.warn(`your packages: ${error.message}`));
  await offerChat(offerChatOptions(true));
  await betas.check();
  await updateTailnet();
  void tailscaleNpm.check();
  const packages = await optional;
  if (packages) await notes.packages(packages.list());
  await packages?.refresh().catch(() => undefined);
}

function offerPackages() {
  return catalogs
    .then(async (catalog) => {
      await writeListing(root, catalog.entries);
      const packages = createPackages({
        catalog,
        root,
        kernel,
        global: await globalDir(kernel),
        ask: confirm,
        emit: (list) => {
          optionalRows = list;
          listPackages();
        },
        onRuntimes: () => runtimes?.refresh(),
        notify: (notice) => notices.show(notice, () => app.show('updates')),
        unnotify: (id) => notices.remove(id),
      });
      updates.handlePackages(async (id, action) => {
        if (!id.startsWith('tools:')) return packages.act(id, action);
        const found = await tools;
        if (!found) throw new Error("SLICC's tools are not available yet.");
        return found.act(id, action);
      });
      await packages.refresh();
      void packages.move().catch((error) => console.warn(`optional packages: ${error.message}`));
      void packages.adopt().catch((error) => console.warn(`runtimes: ${error.message}`));
      return packages;
    })
    .catch((error) => {
      console.warn(`optional packages are unavailable: ${error.message}`);
      return null;
    });
}

const retry = {
  agent: offerChat,
  tailscale: () => tailscale.panel.check(),
  bios: checkPackages,
  kernel: checkPackages,
  ui: checkPackages,
};
updates.handleUserPackages(actOwn);
updates.handle('retry', (id) => retry[id]());
updates.handle('update-now', (id) => retry[id]());
updates.handle('restart-agent', restart);
updates.handle('reload', reload);

async function rows() {
  owned = new Map(Object.entries(owners).map(([id, name]) => [name, id]));
  const manifest = await baseManifest(root);
  const names = Object.keys(manifest.dependencies ?? {});
  const found = await versions(root, names);
  for (const [id, name] of Object.entries(owners)) {
    updates.set(id, { from: found[name], to: found[name] });
  }
  const others = count(names.filter((name) => !owned.has(name)).length);
  updates.set('bios', { from: others, to: others });
  const waiting = (at) => ({ from: at, to: at, state: at ? 'current' : 'queued' });
  updates.set('agent', waiting(await agentVersion()));
  betas.show();
  const tailscaleAt = await tailscaleVersion();
  updates.set('tailscale', { from: tailscaleAt, to: tailscaleAt });
  await listOwn();
}

const opening = storageCutover({
  app,
  library: kernelModule,
  hold: writing,
  tab: board.id,
  drain: () => kernel?.terminate(),
  go: () => location.replace(BIOS),
});

async function startKernel(asked, options) {
  const workers = await chosenWorkers(asked, strictStart);
  if (globalThis.sliccKernelDebug === true) globalThis.sliccWorkerPolicy = workers.said;
  return stored.runs(await opening(createKernel, { ...options, ...workers.options }));
}

function ownerLink(denials) {
  return linkFacade({
    check: async (stamp) => permitted(stamp, await sudoGidOf(kernel).catch(() => undefined)),
    leaders,
    scrub: vault.scrubText,
    trays: trayRequests({ tray, network: reach.port, hub, ask: approvals.askTray }),
    leases: facadeLeases(() => leaseRequests({ ...leaseConfig, wizard: true })),
    refused: ({ pid, uid, tag }) =>
      denials({ pid, uid, tag, op: 'connect', path: LINK_URL, errno: 'EACCES' }),
  });
}

function mountRefused(target, body) {
  const id = `mount-open:${target}`;
  const title = 'SLICC didn’t mount a folder';
  notices.remove(id);
  notices.show({ id, tone: 'warning', title, body, actions: [], session: true }, () => {});
}

async function setUpUsers(kernel) {
  const cone = await addCone(kernel);
  await deviceGroups(kernel).catch((error) => console.warn(`device groups: ${error.message}`));
  ({ moved: guestsMoved } = await guestsAtStart(kernel, attachKernel, {
    agent: await agentVersion(),
  }));
  return cone;
}

async function installProfiles() {
  await installProfile(root, { text, write }).catch((error) => {
    if (fullStorage(error)) notices.show(NO_ROOM, () => {});
    console.warn(`login profile: ${error.message}`);
  });
  await installLeaseCommand(root, kernel, write);
}

async function own() {
  const workers = choosing ?? chooseWorkers();
  folders = createFolders({
    storage: localStorage,
    secret: await offTheRecord(),
    linked: links,
    owner: () => coneIds ?? { uid: 0, gid: 0 },
    refused: mountRefused,
    leftRenames: reportLeft(notices),
  });
  approvals.own();
  const hosts = () => browserHosts();
  ({ poke } = watchOpened({ hosts, own: location.origin }));
  watchSignIns({ hosts, asked: () => poke() });
  if (globalThis.sliccKernelDebug === true) globalThis.sliccBrowserHook = control.hook;
  const denials = denialLog({ root, users: () => kernel?.users, mode });
  const relay = createRelay({ client: () => kernelConnect(kernel, attachKernel)() });
  const declared = runtimeFacades(await installedRuntimes(root).catch(() => []), [LINK_PORT]);
  const version = (await versions(root, [KERNEL]))[KERNEL];
  void kernelRuns(version);
  kernel = await startKernel(workers, {
    root,
    holdFiles: true,
    users: 'off',
    env: { PYTHONPATH: `/${PYTHON}`, FNOX_CONFIG_DIR: FNOX_DIR, ...kernelPort.env() },
    ...protection(),
    network: {
      transport: kind === 'page' ? guestTransport(transport, relay.guest) : transport,
      uplink: exits.uplink,
    },
    cdp: control.hook,
    clipboard: clipboardHook(),
    requests,
    devices: serial.devices,
    commands: {
      append: [
        TOOLS_MODULES,
        USER_MODULES,
        '/opt/slicc/pending/node_modules',
        RUNTIME_MODULES,
        RUNTIME_STUBS,
      ],
    },
    facades: { link: { port: LINK_PORT, hook: ownerLink(denials) }, ...declared },
    ...sealedOption(version, vault, {
      forwardVersion: kernelModule.SEALED_FETCH_VERSION,
      fetch: forwarder,
    }),
    ...folders.options,
    ...kernelUsers(mode, { approve: sudo, onDenial: denials }),
    ...(await firmware(root, text)),
  });
  if (!kernel) return;
  useKernelFiles(await kernelFiles(kernel, attachKernel));
  catalogs = loadCatalog(undefined, { kernel: version });
  void startTools();
  const connect = kernelConnect(kernel, attachKernel);
  runtimes = createRuntimes({
    root,
    client: connect,
    origin: location.origin,
    declared,
    dial: proxyDial(relay.open),
    approve: sudo,
    storage: localStorage,
  });
  void runtimes.refresh();
  void connect()
    .then((client) => runtimes.watch(client))
    .catch((error) => console.warn(`runtimes watch: ${error.message}`));
  const cone = await setUpUsers(kernel);
  await seats.start();
  serial.nodes(kernel);
  coneIds = cone && { uid: cone.uid, gid: cone.gid };
  denials.drain();
  await lockLegacy(kernel, { text, write, root }).catch((error) =>
    console.warn(`legacy files: ${error.message}`)
  );
  await layoutMnt(kernel).catch((error) => console.warn(`/mnt: ${error.message}`));
  await strictStart.until(linkOsRelease(kernel));
  await watchShadows({
    root,
    kernel,
    attach: attachKernel,
    global: await globalDir(kernel),
    report: (message) => console.warn(message),
    adopt: async () => (await optional)?.adopt(),
  }).catch((error) => console.warn(`unshadow watch: ${error.message}`));
  if (mode === 'report') {
    await watchProtected({
      kernel,
      attach: attachKernel,
      paths: PROTECTED,
      log: denials,
      busy: (path) => installing(kernel, path),
    }).catch((error) => console.warn(`protect watch: ${error.message}`));
  }
  await installProfiles();
  if (mode !== 'off') {
    await installCommand(root, kernel, write).catch((error) =>
      console.warn(`slicc-denials: ${error.message}`)
    );
  }
  await seedPnpmConfig(kernel);
  exits.attach(kernel);
  if (globalThis.sliccKernelDebug === true) {
    globalThis.sliccKernelClient = async () => attachKernel(await kernel.connect());
    globalThis.sliccRequestsClient = async () => attachKernel(await kernel.connect({ requests }));
    globalThis.sliccAgentSource = () => {
      const source = kernelSource(kernel);
      return { ...source, client: async (options) => attachKernel(await source.connect(options)) };
    };
    globalThis.sliccLinkedBrowsers = () => linkedBrowsers(() => links);
    globalThis.sliccRuntimes = runtimes;
    globalThis.sliccInstallerClient = kernelConnect(kernel, attachKernel, { tag: WRITER });
  }
  policy?.close();
  if (typeof kernel.attest === 'function' && typeof kernel.watch === 'function') {
    policy = createPolicySync({ kernel, vault, report: (message) => console.warn(message) });
    await seedPolicies(kernel, attachKernel).catch(() =>
      console.warn('the credential policy is unavailable')
    );
    await policy.start().catch(() => console.warn('the credential policy is unavailable'));
  } else {
    await seedFnox(kernel, attachKernel).catch(() =>
      console.warn('the credential policy is unavailable')
    );
  }
  if (forwardKernel) {
    const placeholders = (list) => {
      void kernel.sealed.setPlaceholders(list).catch(() => policy?.close());
    };
    vault.port.on('placeholders', placeholders);
    placeholders(vault.placeholders());
  }
  await nameSudoGid(vault, kernel, localStorage);
  installLocal(links);
  pairing.start();
  tray?.start();
  void sweepPreviews();
  leaders.start();
  files = await folders.attach(kernel, model);
  files.files.on('mounts', links.changed);
  const served = serveUpdates(updates);
  const routes = serveNetwork(reach.port);
  serving = createOs({ ...served.handlers, ...routes.handlers, held: () => composer.held() });
  composer.on((line) => serving.emit('held', line));
  served.forward(serving);
  routes.forward(serving);
  await rows();
  await announce(null);
  if (enforced())
    dropProtectedMounts({ storage: localStorage, key: KEY, paths: PROTECTED, notices });
  const restoring = folders.restore();
  void tailscale.start({
    kernel,
    ready: restoring,
    traits: reach.transport.traits,
    install: installTailnet,
  });
  if (await agentStartable()) void startOnce();
  optional = offerPackages();
  document.addEventListener('visibilitychange', () => {
    if (visible()) void check();
  });
  setInterval(check, 15 * 60 * 1000);
  await check();
}

async function follow() {
  const facade = followKernel({
    port: stored.unlessLost(async () => (await board.ports(['kernel'])).kernel),
    attach: (port) => attachKernel(port, { requests }),
  });
  serveLoopback(facade);
  model = askingFiles(
    createKernelModel({
      kernel: facade,
      root,
      storage: localStorage,
      files: { skip: [...skip, ...homeSkips(await text(root, 'etc/passwd'))], hide },
      terminals: { env: { PS1: 'slicc:\\w\\$ ', SLICC_TAB: board.id } },
    })
  );
  files = model;
  const waiting = claimed.owner ? updates : createUpdates({ ready: true });
  app.model = {
    ...model,
    agent: heldAgent(model.agent, composer),
    updates: waiting,
    notices,
    approvals: approving,
    live: live.port,
    switches: switches.port,
    capture: recorder,
    network: reach.port,
    browser: browser.port,
    vault: asking.vault,
    ...support,
    tabs,
  };
  await app.updateComplete;
  presentation = present({
    app,
    board,
    tabs,
    base,
    versions: mine,
    chat: () => loadChat(),
    wrap: (agent) => onSend(browser.stopping(agent), keep.sent),
    guests: guests && seatNotices(guests, notices),
    watch: seats.watch,
    storage: localStorage,
    login,
    disk: () => biosHash(read),
  });
  const attached = presentation.next();
  void presentation.attach();
  void offerPairing();
  const settled = () => offerPairing(true);
  void attached.then(settled, settled);
}

async function alone() {
  await follow();
  await own();
}

async function takeOver(task) {
  await claimed.next;
  if (await usable()) await task();
}

if (!shared && !claimed.owner) {
  void takeOver(alone);
  tabs.set({ role: 'alone' });
  app.model = {
    ...askingFiles(
      createKernelModel({
        kernel: { openTerminal: () => new Promise(() => {}) },
        root,
        storage: localStorage,
        terminals: { open: 0 },
      })
    ),
    tabs,
  };
} else {
  await follow();
  if (claimed.owner) await own();
  else void takeOver(own);
}
