import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';
import { BLANKED, guardProtected as stockGuard } from '../../src/seed/guard.js';
import { errorFrame, failed, flush, protocol } from './guard-ordering-fixture.mjs';
import * as stateFixture from './guard-state-fixture.mjs';

const SEED = new URL('../../src/seed/', import.meta.url);
const NS = 2 ** 30;
const summary = {};

const MUTANTS = {
  'admit-any-b': [
    `    if (this.clientAttachPending(info.targetId)) {
      this.holdClientAttachEvent(info.targetId, message, parent, sessionId);
      return true;
    }
    this.cut(sessionId, parent, false);`,
    `    if (this.clientAttachPending(info.targetId)) return false;
    this.cut(sessionId, parent, false);`,
  ],
  'sticky-false-b': [
    '    const sticky = this.ownOrigin(info.targetId);',
    '    const sticky = false;',
  ],
  'replaced-false-b': ['    return sticky || committed;', '    return false;'],
};

registerHooks({
  resolve(specifier, context, next) {
    const mutant = context.parentURL && URL.parse(context.parentURL)?.searchParams.get('probe');
    const resolved = next(specifier, context);
    if (!mutant || !MUTANTS[mutant] || specifier !== './guard.js') return resolved;
    return { ...resolved, url: `${resolved.url}?probe=${mutant}` };
  },
  load(url, context, next) {
    const mutant = URL.parse(url)?.searchParams.get('probe');
    const loaded = next(url, context);
    if (!mutant || !MUTANTS[mutant] || !url.split('?')[0].endsWith('/guard.js')) return loaded;
    const [from, to] = MUTANTS[mutant];
    const source = String(loaded.source);
    summary[`anchor:${mutant}`] = source.split(from).length - 1;
    return { ...loaded, source: source.replace(from, to) };
  },
});

const loadGuard = async (mutant) =>
  mutant
    ? (await import(`${new URL('guard.js', SEED).href}?probe=${mutant}`)).guardProtected
    : stockGuard;

const TRACED = [
  'skippedAttachment',
  'privateAttachment',
  'confirmHeldAncestry',
  'suppressReplacedBlankAttach',
  'replacedBlank',
  'clientAttachPending',
  'holdClientAttachEvent',
  'releaseClientAttachHold',
  'resumeClientAttachEvent',
  'forgetClientAttachesForTarget',
  'watch',
  'showAttachment',
  'announceAttachment',
  'publishing',
  'undoAdmission',
  'reprove',
  'stranded',
  'shownTarget',
  'cut',
];

const shape = (value) => {
  if (value === undefined || value === null || typeof value === 'boolean') return value ?? null;
  if (typeof value === 'string') return 'str';
  return typeof value;
};

function trace(guard, watch) {
  const log = [];
  const hit = (value) => typeof value === 'string' && watch.some((key) => value.includes(key));
  const tagOf = (args) => {
    const keys = [];
    for (const arg of args) {
      if (hit(arg)) keys.push(arg);
      else if (arg && typeof arg === 'object') {
        for (const key of [
          arg.params?.sessionId,
          arg.params?.targetInfo?.targetId,
          arg.targetId,
          arg.sessionId,
        ])
          if (hit(key)) keys.push(key);
      }
    }
    return [...new Set(keys)].join(',');
  };
  for (const name of TRACED) {
    const original = guard[name];
    if (typeof original !== 'function') {
      log.push([name, 'absent']);
      continue;
    }
    guard[name] = function traced(...args) {
      const tag = tagOf(args);
      if (!tag || log.length > 160) return original.apply(this, args);
      const step = log.length;
      log.push([name, tag, '>']);
      const out = original.apply(this, args);
      const done = (value) => log.push([name, tag, step, shape(value)]);
      if (out && typeof out.then === 'function')
        out.then(done, (error) => log.push([name, tag, step, `threw ${error?.message}`]));
      else done(out);
      return out;
    };
  }
  return log;
}

const attaches = (list) =>
  list
    .filter((message) => message.method === 'Target.attachToTarget')
    .map((message) => `${message.id >= NS ? 'guard' : 'client'}:${message.params?.targetId}`);

function capturing(protect = stockGuard) {
  const box = {};
  const wrapped = (raw, origin) => {
    raw.captureGuard = (instance) => {
      box.guard = instance;
    };
    return protect(raw, origin);
  };
  return { box, wrapped };
}

function blankInfo(entry) {
  entry.info.url = BLANKED;
  entry.info.title = 'blocked';
  entry.tree.frame = {
    id: entry.info.targetId,
    url: BLANKED,
    securityOrigin: '://',
    loaderId: `${entry.info.targetId}-blank-loader`,
  };
}

const clientAttaches = (wire, targetId, from = 0) =>
  wire.delivered
    .slice(from)
    .filter(
      (message) =>
        message.method === 'Target.attachedToTarget' &&
        message.params?.targetInfo?.targetId === targetId
    )
    .map((message) => message.params.sessionId);

async function advance(timers, ms) {
  for (let left = ms; left > 0; left -= 100) {
    timers.tick(Math.min(100, left));
    await flush();
  }
}

async function openOpener(wire, id) {
  wire.target(`${id}-opener`);
  const openerSession = await wire.attach(`${id}-opener`);
  const auto = { autoAttach: true, waitingForDebuggerOnStart: true, flatten: true };
  await wire.send('Target.setAutoAttach', auto);
  await wire.send('Target.setAutoAttach', auto, openerSession);
  return openerSession;
}

async function cutProtectedPopup(wire, id, timers) {
  const openerSession = await openOpener(wire, id);
  const entry = wire.target(id);
  entry.info.url = failed;
  entry.info.title = '';
  entry.info.openerId = `${id}-opener`;
  entry.info.canAccessOpener = true;
  entry.tree.frame = {
    id,
    url: failed,
    securityOrigin: new URL(failed).origin,
    loaderId: `${id}-protected-loader`,
  };
  wire.hold((message) => message.method === 'Target.detachFromTarget');
  const auto = `${id}-auto`;
  wire.sessions.set(auto, id);
  wire.emit({
    method: 'Target.attachedToTarget',
    sessionId: openerSession,
    params: { sessionId: auto, targetInfo: { ...entry.info, attached: true }, waitingForDebugger: true },
  });
  await flush();
  await flush();
  await advance(timers, 2000);
  for (const message of [...wire.held])
    if (message.params?.sessionId === auto) wire.release(message, { result: {} });
  wire.emit({
    method: 'Target.detachedFromTarget',
    sessionId: openerSession,
    params: { sessionId: auto },
  });
  await flush();
  return { entry, openerSession };
}

async function blankedAutoAttach(wire, entry, openerSession, sessionId) {
  blankInfo(entry);
  wire.hold((message) => {
    if (message.method !== 'Target.getTargetInfo' || message.params?.targetId !== entry.info.targetId)
      return false;
    queueMicrotask(() => wire.release(message, { result: { targetInfo: { ...entry.info } } }));
    return true;
  });
  wire.sessions.set(sessionId, entry.info.targetId);
  wire.emit({
    method: 'Target.attachedToTarget',
    sessionId: openerSession,
    params: {
      sessionId,
      targetInfo: {
        targetId: entry.info.targetId,
        type: 'page',
        url: '',
        title: '',
        openerId: entry.info.openerId,
        canAccessOpener: true,
        attached: true,
      },
      waitingForDebugger: false,
    },
  });
  await flush();
}

function emitIntruder(wire, entry, openerSession, intruder) {
  wire.sessions.set(intruder, entry.info.targetId);
  wire.emit({
    method: 'Target.attachedToTarget',
    sessionId: openerSession,
    params: { sessionId: intruder, targetInfo: { ...entry.info, attached: true }, waitingForDebugger: false },
  });
}

const detaches = (wire, sessionId) =>
  wire.sent.filter(
    (message) => message.method === 'Target.detachFromTarget' && message.params?.sessionId === sessionId
  ).length;

for (const holdKind of ['every-attach', 'client-attach-only']) {
  test(`probe bookkeeping ${holdKind}`, { timeout: 20000 }, async (t) => {
    const { box, wrapped } = capturing();
    const wire = protocol(t, wrapped);
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const id = `bk-${holdKind}`;
    const { entry, openerSession } = await cutProtectedPopup(wire, id, t.mock.timers);
    blankInfo(entry);
    await blankedAutoAttach(wire, entry, openerSession, `${id}-second`);
    await advance(t.mock.timers, 2000);
    const log = trace(box.guard, [id]);
    const sentFrom = wire.sent.length;
    wire.hold(
      (message) =>
        message.method === 'Target.attachToTarget' &&
        (holdKind === 'every-attach' || message.id < NS)
    );
    void wire.send('Target.attachToTarget', { targetId: entry.info.targetId, flatten: true });
    await flush();
    emitIntruder(wire, entry, openerSession, `${id}-held`);
    for (let i = 0; i < 6; i++) await flush();
    const row = {
      sentAttaches: attaches(wire.sent.slice(sentFrom)),
      heldAttaches: attaches(wire.held),
      pendingAttachments: box.guard.pendingAttachments?.size,
      clientPending: Boolean(box.guard.clientAttachPending(entry.info.targetId)),
      pendingHold: box.guard.pendingClientAttaches.has(entry.info.targetId),
      intruderDelivered: clientAttaches(wire, entry.info.targetId).includes(`${id}-held`),
      intruderDetached: detaches(wire, `${id}-held`),
    };
    wire.emit({ method: 'Target.targetDestroyed', params: { targetId: entry.info.targetId } });
    for (let i = 0; i < 4; i++) await flush();
    row.pendingHoldAfterDestroy = box.guard.pendingClientAttaches.has(entry.info.targetId);
    row.intruderDetachedAfterDestroy = detaches(wire, `${id}-held`);
    row.trace = log;
    summary[`bookkeeping:${holdKind}`] = row;
  });
}

for (const mutant of [undefined, 'sticky-false-b', 'replaced-false-b']) {
  test(`probe reattach ${mutant ?? 'stock'}`, { timeout: 20000 }, async (t) => {
    const { box, wrapped } = capturing(await loadGuard(mutant));
    const wire = protocol(t, wrapped);
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const id = `ra-${mutant ?? 'stock'}`;
    const { entry, openerSession } = await cutProtectedPopup(wire, id, t.mock.timers);
    const log = trace(box.guard, [id]);
    const from = wire.delivered.length;
    await blankedAutoAttach(wire, entry, openerSession, `${id}-second`);
    await advance(t.mock.timers, 2000);
    summary[`reattach:${mutant ?? 'stock'}`] = {
      published: clientAttaches(wire, entry.info.targetId, from).includes(`${id}-second`),
      detached: detaches(wire, `${id}-second`),
      trace: log,
    };
  });
}

for (const [mutant, holdKind] of [
  [undefined, 'every-attach'],
  ['admit-any-b', 'every-attach'],
  [undefined, 'client-attach-only'],
  ['admit-any-b', 'client-attach-only'],
]) {
  test(`probe pending ${mutant ?? 'stock'} ${holdKind}`, { timeout: 20000 }, async (t) => {
    const { box, wrapped } = capturing(await loadGuard(mutant));
    const wire = protocol(t, wrapped);
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const id = `pd-${mutant ?? 'stock'}-${holdKind}`;
    const { entry, openerSession } = await cutProtectedPopup(wire, id, t.mock.timers);
    blankInfo(entry);
    await blankedAutoAttach(wire, entry, openerSession, `${id}-second`);
    await advance(t.mock.timers, 2000);
    const from = wire.delivered.length;
    const intruder = `${id}-intruder`;
    const log = trace(box.guard, [id]);
    wire.hold(
      (message) =>
        message.method === 'Target.attachToTarget' &&
        (holdKind === 'every-attach' || message.id < NS)
    );
    const pending = wire.send('Target.attachToTarget', {
      targetId: entry.info.targetId,
      flatten: true,
    });
    await flush();
    emitIntruder(wire, entry, openerSession, intruder);
    for (let i = 0; i < 6; i++) await flush();
    const beforeRelease = {
      held: attaches(wire.held),
      pendingHold: box.guard.pendingClientAttaches.has(entry.info.targetId),
    };
    for (const message of [...wire.held])
      if (message.method === 'Target.attachToTarget') wire.release(message);
    wire.hold(() => false);
    const attached = await pending;
    const reply = attached.result?.sessionId;
    wire.sessions.set(reply, entry.info.targetId);
    wire.emit({
      method: 'Target.attachedToTarget',
      params: { sessionId: reply, targetInfo: { ...entry.info, attached: true }, waitingForDebugger: false },
    });
    for (let i = 0; i < 6; i++) await flush();
    summary[`pending:${mutant ?? 'stock'}:${holdKind}`] = {
      beforeRelease,
      reply: reply === `client-${entry.info.targetId}` ? 'client-namespace' : shape(reply),
      delivered: clientAttaches(wire, entry.info.targetId, from).map((session) =>
        session === intruder ? 'intruder' : session === reply ? 'reply' : 'other'
      ),
      intruderDetached: detaches(wire, intruder),
      trace: log,
    };
  });
}

test('probe stranded reject', { timeout: 20000 }, async (t) => {
  const { box, wrapped } = capturing();
  const wire = stateFixture.protocol(t, wrapped);
  const entry = wire.target('host', 'page', stateFixture.plainFrame('host'));
  let arm = false;
  const trees = [];
  wire.hold((message) => {
    if (message.method !== 'Page.getFrameTree') return false;
    if (!entry.info.url?.includes('protected.invalid')) return false;
    const stack = new Error().stack ?? '';
    const record = {
      arm,
      session: message.sessionId === 'guard-host' ? 'guard-host' : shape(message.sessionId),
      showAttachment: stack.includes('showAttachment'),
      stranded: stack.includes('stranded'),
      reads: 0,
    };
    trees.push(record);
    queueMicrotask(() => {
      const frame = stateFixture.errorFrame('host');
      entry.tree = { frame };
      if (arm && message.sessionId === 'guard-host' && record.showAttachment) {
        wire.release(
          message,
          {
            result: {
              get frameTree() {
                record.reads += 1;
                if (record.reads <= 2) return { frame };
                throw new Error('stranded rejected');
              },
            },
          },
          true
        );
        return;
      }
      wire.release(message, { result: { frameTree: { frame } } });
    });
    return true;
  });
  await wire.attach('host');
  await flush();
  entry.tree = { frame: stateFixture.errorFrame('host') };
  entry.info.url = `${stateFixture.failed}?private=query#fragment`;
  entry.info.title = 'private';
  wire.emit({
    method: 'Page.frameNavigated',
    sessionId: 'guard-host',
    params: { frame: stateFixture.errorFrame('host') },
  });
  wire.emit({ method: 'Target.targetInfoChanged', params: { targetInfo: entry.info } });
  await flush();
  await new Promise((resolve) => setTimeout(resolve, 150));
  const log = trace(box.guard, ['host']);
  arm = true;
  const before = wire.delivered.length;
  wire.attached('host', undefined, 'client-host-2');
  await flush();
  await new Promise((resolve) => setTimeout(resolve, 100));
  wire.attached('host', undefined, 'client-host-2');
  await flush();
  await new Promise((resolve) => setTimeout(resolve, 1200));
  summary.stranded = {
    trees,
    shown: wire.delivered
      .slice(before)
      .filter(
        (message) =>
          message.method === 'Target.attachedToTarget' && message.params?.sessionId === 'client-host-2'
      ).length,
    trace: log,
  };
});

test('probe protected-error-tree publication', { timeout: 20000 }, async (t) => {
  const { box, wrapped } = capturing();
  const wire = protocol(t, wrapped);
  const entry = wire.target('live');
  const original = await wire.attach('live');
  await wire.send('Network.enable', {}, original);
  await wire.send('Runtime.evaluate', { expression: '1' }, original);
  entry.info = { ...entry.info, url: 'chrome-error://chromewebdata/' };
  entry.tree = { frame: errorFrame('live') };
  const second = 'client-second';
  wire.sessions.set(second, 'live');
  const log = trace(box.guard, ['live', second]);
  const from = wire.sent.length;
  wire.emit({
    method: 'Target.attachedToTarget',
    params: { sessionId: second, targetInfo: entry.info, waitingForDebugger: false },
  });
  await flush();
  await flush();
  const guard = box.guard;
  summary.errorTree = {
    published: wire.delivered.some(
      (message) => message.method === 'Target.attachedToTarget' && message.params.sessionId === second
    ),
    sent: wire.sent
      .slice(from)
      .map((message) => `${message.id >= NS ? 'guard' : 'client'}:${message.method}:${message.sessionId === second ? 'second' : message.sessionId === original ? 'original' : shape(message.sessionId)}`),
    errorRecord: shape(guard.errorRecord?.('live')),
    unreachable: guard.errorRecord?.('live')?.unreachableUrl === failed,
    trace: log,
  };
});

test('probe summary', () => {
  assert.fail(`PROBE ${JSON.stringify(summary)}`);
});
