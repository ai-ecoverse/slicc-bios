import { attachKernel } from '@ai-ecoverse/slicc-kernel';
import {
  DEFAULT_MAX_AGE,
  endNotice,
  ensureDir,
  kernelGate,
  leaderOf,
  messageOf,
  quietUndelivered,
  RUN_ERRORS,
  RUN_POLL_MS,
  RUN_REASONS,
  runnable,
  runPaths,
  runRows,
  runTag,
  signalGroup,
  signalSurvivors,
  startNotice,
  validPgid,
  withoutArgv,
} from './approvals-run.js';
import { whyNot } from './rights.js';
import { told } from './tabs.js';
import { fromGuest, runTags } from './tags.js';
import { connectionLabel } from './users.js';

export {
  DEFAULT_MAX_AGE,
  endNotice,
  kernelGate,
  NOTICE_NO_ARGV,
  quietUndelivered,
  RUN_ERRORS,
  RUN_REASONS,
  runnable,
  runPaths,
  runsHome,
  runTag,
  SUDO_RUN_PROTOCOL,
  startNotice,
  tooOld,
  validPgid,
} from './approvals-run.js';

const CHANNEL = 'slicc-approvals';
const SAFE = /^[\w@%+=:,./-]+$/;

export function quote(word) {
  return SAFE.test(word) ? word : `'${String(word).replaceAll("'", `'\\''`)}'`;
}

export function requester(stamp) {
  const { user } = stamp;
  const parsed = connectionLabel(stamp, user);
  if (parsed?.kind === 'agent' && typeof parsed.agentId === 'string') {
    return { kind: 'agent', name: user, agentId: parsed.agentId };
  }
  if (parsed?.kind === 'user' && typeof parsed.where === 'string') {
    const where = parsed.where.startsWith('terminal:') ? 'a terminal' : parsed.where;
    return { kind: 'user', name: user, where };
  }
  return { kind: 'user', name: user };
}

function noSudo(req) {
  const why = whyNot(req, 'sudo');
  return why && { answer: 'deny', message: `sudo: ${why}` };
}

export const BIOS_APPROVAL = 'bios:';

export function biosApprovalId(id) {
  const raw = String(id);
  return raw.startsWith(BIOS_APPROVAL) ? raw : `${BIOS_APPROVAL}${raw}`;
}

const itself = (user) => user;

function asker(req, nameOf) {
  const from = requester(req);
  const guest = fromGuest(req);
  if (from.kind !== 'agent' && !guest) return from;
  const on = nameOf(req.user);
  return { ...from, kind: 'agent', name: guest ? `A guest run on ${on}` : on };
}

export function approval(req, nameOf = itself) {
  return {
    id: biosApprovalId(req.id),
    kind: 'sudo',
    requester: asker(req, nameOf),
    command: req.validate
      ? `start a sudo timestamp for ${req.user} (no command)`
      : [req.path ?? req.argv[0], ...req.argv.slice(1)].map(quote).join(' '),
    target: req.target,
    cwd: req.cwd,
    createdAt: req.createdAt,
    expiresAt: req.expiresAt,
    always: false,
  };
}

export const TRAY_WAIT = 5 * 60 * 1000;
let trays = 0;

export function trayApproval({ op, stamp, device }, now = Date.now()) {
  trays += 1;
  return {
    id: `tray:${now}:${trays}`,
    kind: 'tray',
    op,
    requester: requester(stamp ?? {}),
    ...(device ? { device: { id: device.id, name: device.name } } : {}),
    createdAt: now,
    expiresAt: now + TRAY_WAIT,
  };
}

function copied(req) {
  try {
    return structuredClone(req);
  } catch {
    return null;
  }
}

export function replayOf(req) {
  if (!req || typeof req !== 'object') return null;
  const { id, user, argv } = req;
  if (typeof id !== 'string' && typeof id !== 'number') return null;
  if (typeof user !== 'string' || !Array.isArray(argv)) return null;
  const kept = copied(req);
  return kept && { ...kept, id: String(id) };
}

function emitter() {
  const listeners = new Map();
  let missed = 0;
  return {
    on(type, listener) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(listener);
      return () => listeners.get(type).delete(listener);
    },
    emit(type, value) {
      for (const listener of [...(listeners.get(type) ?? [])])
        if (!told('approvals', listener, value)) missed += 1;
    },
    heard(step) {
      const before = missed;
      step();
      return missed === before;
    },
  };
}

function settler({ waiting, heard, remember, end, channel, publish, now }) {
  return (id, decision, reason) => {
    const entry = waiting.get(id);
    if (!entry) return;
    if (entry.publishing) {
      entry.held ??= [decision, reason];
      return;
    }
    waiting.delete(id);
    const record = (answer, why) =>
      remember(settledRecord(entry.item, answer, why, now()), { replay: entry.replay });
    const kept = heard(() => record(decision, reason)) || decision === 'deny';
    if (!kept) record('deny', 'withdrawn');
    const why = kept ? reason : 'withdrawn';
    entry.resolve(kept ? decision : 'deny');
    end(id, why);
    channel.postMessage({ ended: { id, reason: why } });
    publish();
  };
}

function settledRecord(item, decision, reason, at) {
  if (reason === 'expired')
    return { approval: item, state: 'unanswered', reason: 'timeout', decidedAt: at };
  if (reason === 'withdrawn')
    return { approval: item, state: 'withdrawn', reason: 'withdrawn', decidedAt: at };
  if (decision === 'once' || decision === 'always')
    return {
      approval: item,
      state: 'approved',
      decidedAt: at,
      answer: decision,
      decidedBy: 'you',
    };
  return { approval: item, state: 'rejected', decidedAt: at, decidedBy: 'you' };
}

function takeEndTell(held, id) {
  const prior = held.get(id) ?? {};
  if (prior.endTold) return false;
  held.set(id, { ...prior, endTold: true });
  return true;
}

const later = (fn, ms) => setTimeout(fn, ms).unref?.();

const survivorsOf = (rows, leader) => rows.map((row) => row.pid).filter((pid) => pid !== leader);

function withSurvivors(run, pids) {
  const { survivors: _before, ...rest } = run;
  return pids.length ? { ...rest, survivors: pids } : rest;
}

async function leftOf(ctx, id, target, leader) {
  const rows = await runRows(await ctx.procs(), id, target);
  return rows ? survivorsOf(rows, leader) : [];
}

function leftSoon(ctx, id, target, leader) {
  let timer;
  const late = new Promise((resolve) => {
    timer = setTimeout(resolve, ctx.pollMs, null);
  });
  return Promise.race([leftOf(ctx, id, target, leader), late]).finally(() => clearTimeout(timer));
}

const UNSEEN_TRIES = 5;

function linger(ctx, id, target, tries = 0) {
  const { listed, remember, procs, pollMs, lingering } = ctx;
  if (lingering.has(id)) return;
  lingering.add(id);
  let misses = 0;
  const tick = async () => {
    const rows = await runRows(await procs(), id, target);
    const record = listed().find((entry) => entry.approval.id === id);
    const run = record?.run;
    const kept = run?.survivors ?? [];
    const pids = rows && run ? survivorsOf(rows, run.pid) : kept;
    if (pids.join() !== kept.join()) remember({ ...record, run: withSurvivors(run, pids) });
    if (!rows) misses += 1;
    const retry = !rows && misses <= tries;
    if ((pids.length || retry) && !liveRun(run)) later(tick, pollMs);
    else lingering.delete(id);
  };
  later(tick, pollMs);
}

function keep(ctx, record, left) {
  if (!record?.run || liveRun(record.run) || left?.length === 0) return;
  if (left) ctx.remember({ ...record, run: withSurvivors(record.run, left) });
  linger(ctx, record.approval.id, record.approval.target, left ? 0 : UNSEEN_TRIES);
}

function watchEnded(ctx, { started, id, record, running, paths, replay }) {
  const { listed, held, remember, runs, tell, now } = ctx;
  const target = record.approval.target;
  void Promise.resolve(started.ended)
    .then(async (exit) => {
      const left = await leftSoon(ctx, id, target, started.pid);
      const current = listed().find((item) => item.approval.id === id);
      if (current?.run?.state === 'stopped' || !takeEndTell(held, id)) {
        keep(ctx, current, left);
        return;
      }
      const prior = current?.run ?? running;
      const base = current ?? record;
      const status = exit?.status === undefined ? {} : { status: exit.status };
      const signal = exit?.signal ? { signal: exit.signal } : {};
      const endedAt = now();
      const next = {
        ...base,
        run: withSurvivors({ ...prior, state: 'done', endedAt, ...status, ...signal }, left ?? []),
      };
      remember(next, { replay, pgid: started.pgid });
      runs.delete(id);
      void tell(endNotice(next, paths, { ...exit, endedAt }, { replay }));
      if (!left || left.length) linger(ctx, id, target, left ? 0 : UNSEEN_TRIES);
    })
    .catch(async (error) => {
      const left = await leftSoon(ctx, id, target, started.pid);
      const current = listed().find((item) => item.approval.id === id);
      if (current?.run?.state === 'stopped') {
        keep(ctx, current, left);
        return;
      }
      const prior = current?.run ?? running;
      const base = current ?? record;
      const failed = { ...prior, state: 'failed', endedAt: now(), error: messageOf(error) };
      remember({ ...base, run: withSurvivors(failed, left ?? []) }, { replay });
      runs.delete(id);
      if (!left || left.length) linger(ctx, id, target, left ? 0 : UNSEEN_TRIES);
    });
}

async function finishStop(ctx, id, record, baseRun, started, paths, replay) {
  const { held, kernel, remember, runs, tell, now } = ctx;
  const running = { ...baseRun, state: 'running', pid: started.pid };
  const mine = takeEndTell(held, id);
  runs.delete(id);
  try {
    await signalGroup(kernel(), started.pgid);
  } catch (error) {
    held.set(id, { ...(held.get(id) ?? {}), stop: false, pgid: started.pgid, endTold: false });
    runs.set(id, { pgid: started.pgid, ended: started.ended });
    remember(
      { ...record, runnable: true, run: { ...running, error: messageOf(error) } },
      { pgid: started.pgid }
    );
    return running;
  }
  held.set(id, { ...(held.get(id) ?? {}), stop: false, pgid: started.pgid });
  const endedAt = now();
  const stopped = { ...baseRun, state: 'stopped', pid: started.pid, endedAt };
  const next = { ...record, runnable: true, run: stopped };
  remember(next, { pgid: started.pgid });
  if (mine)
    void tell(endNotice(next, paths, { endedAt, stopped: true }, { replay, stopped: true }));
  return stopped;
}

async function runOwned(ctx, id) {
  const { listed, held, gatesOf, remember, heard, kernel, folder, runner, runs, tell, now } = ctx;
  const record = listed().find((entry) => entry.approval.id === id);
  if (!record) throw new Error("This request isn't here.");
  const entry = held.get(id);
  const verdict = runnable(record, now(), gatesOf(entry?.replay));
  if (verdict !== true) throw new Error(verdict.reason);
  const replay = entry?.replay;
  if (!replay) throw new Error(RUN_REASONS.missing);
  const client = kernel();
  if (typeof client?.sudoRun !== 'function') throw new Error(RUN_REASONS.kernel);
  const who = runner() ?? { by: 'you' };
  const at = now();
  const paths = runPaths(replay.user, id);
  const baseRun = {
    by: who.by,
    ...(who.device ? { device: who.device } : {}),
    at,
    stdout: paths.stdout,
    stderr: paths.stderr,
  };
  const shown = heard(() =>
    remember({ ...record, runnable: true, run: { ...baseRun, state: 'starting' } }, { replay })
  );
  try {
    if (!shown) throw new Error(RUN_ERRORS.unshown);
    await folder(replay, paths.dir);
    const started = await client.sudoRun(replay, {
      stdout: paths.stdout,
      stderr: paths.stderr,
      tag: runTag(id),
    });
    const running = { ...baseRun, state: 'running', pid: started.pid };
    remember({ ...record, runnable: true, run: running }, { replay, pgid: started.pgid });
    runs.set(id, { pgid: started.pgid, ended: started.ended });
    void tell(startNotice({ ...record, run: running }, paths, { pid: started.pid, at, replay }));
    if (held.get(id)?.stop) {
      const stopped = await finishStop(ctx, id, record, baseRun, started, paths, replay);
      watchEnded(ctx, { started, id, record, running: stopped, paths, replay });
      return;
    }
    watchEnded(ctx, { started, id, record, running, paths, replay });
  } catch (error) {
    held.set(id, { ...(held.get(id) ?? {}), stop: false });
    remember(
      { ...record, run: { ...baseRun, state: 'failed', endedAt: now(), error: messageOf(error) } },
      { replay }
    );
    runs.delete(id);
    throw new Error(messageOf(error));
  }
}

async function peekEnded(ended) {
  if (!ended || typeof ended.then !== 'function') return undefined;
  let settled;
  void Promise.resolve(ended).then(
    (exit) => {
      settled = { exit };
    },
    () => {
      settled = { exit: null };
    }
  );
  await Promise.resolve();
  return settled;
}

const liveRun = (run) => run?.state === 'running' || run?.state === 'starting';

const whose = (requester) => requester?.agentId ?? requester?.name;

function sameAsk(item, given) {
  const replay = replayOf(given);
  if (!replay) return null;
  const made = approval(replay);
  const same =
    made.command === item.command &&
    made.cwd === item.cwd &&
    made.target === item.target &&
    whose(made.requester) === whose(item.requester);
  return same ? replay : null;
}

function endGone(ctx, record, rows = []) {
  const { held, remember, tell, now } = ctx;
  const id = record.approval.id;
  const endedAt = now();
  if (record.run.state === 'starting') {
    remember({
      ...record,
      run: { ...record.run, state: 'failed', endedAt, error: RUN_ERRORS.interrupted },
    });
    return;
  }
  const left = survivorsOf(rows, record.run.pid);
  const done = withSurvivors({ ...record.run, state: 'done', endedAt }, left);
  const next = remember({ ...record, run: done });
  if (takeEndTell(held, id))
    void tell(endNotice(next, null, { endedAt }, { replay: held.get(id)?.replay }));
  if (left.length) linger(ctx, id, record.approval.target);
}

function watchGone(ctx, id, pid, target) {
  const { listed, runs, procs, pollMs } = ctx;
  const tick = async () => {
    const rows = await runRows(await procs(), id, target);
    const record = listed().find((entry) => entry.approval.id === id);
    const run = record?.run;
    if (run?.pid !== pid || (run.state !== 'running' && run.state !== 'stopped')) return;
    if (!rows || rows.some((row) => row.pid === pid)) {
      later(tick, pollMs);
      return;
    }
    runs.delete(id);
    if (run.state === 'running') endGone(ctx, record, rows);
    else keep(ctx, record, survivorsOf(rows, pid));
  };
  later(tick, pollMs);
}

async function reattach(ctx, id) {
  const { listed, held, runs, remember, procs, inherited } = ctx;
  const record = listed().find((entry) => entry.approval.id === id);
  if (!liveRun(record?.run)) {
    inherited.delete(id);
    return null;
  }
  const target = record.approval.target;
  const rows = await runRows(await procs(), id, target);
  if (!rows) return undefined;
  inherited.delete(id);
  if (!rows.length) {
    endGone(ctx, record);
    return null;
  }
  const lead = leaderOf(rows);
  held.set(id, { ...(held.get(id) ?? {}), pgid: lead.pgid });
  runs.set(id, { pgid: lead.pgid });
  remember({ ...record, run: { ...record.run, state: 'running', pid: lead.pid } });
  watchGone(ctx, id, lead.pid, target);
  return lead.pgid;
}

function attach(ctx, id) {
  const { attaching } = ctx;
  if (attaching.has(id)) return attaching.get(id);
  const found = reattach(ctx, id).finally(() => attaching.delete(id));
  attaching.set(id, found);
  return found;
}

function inherit(ctx, { approval, run }) {
  if (liveRun(run)) ctx.inherited.add(approval.id);
  else if (run?.survivors?.length) linger(ctx, approval.id, approval.target);
}

function adoptAll(ctx) {
  return Promise.all([...ctx.inherited].map((id) => attach(ctx, id)));
}

function keepAdopting(ctx) {
  void adoptAll(ctx).then(() => {
    if (ctx.inherited.size) later(() => keepAdopting(ctx), ctx.pollMs);
  });
}

async function stopSurvivors(ctx, record) {
  const { kernel, procs } = ctx;
  const { id, target } = record.approval;
  const client = await procs();
  const rows = await runRows(client, id, target);
  if (!rows) throw new Error(RUN_ERRORS.unseen);
  const listed = rows.filter(
    (row) => row.pid !== record.run.pid && record.run.survivors.includes(row.pid)
  );
  linger(ctx, id, target);
  if (!listed.length) return;
  const killer = typeof client.kill === 'function' ? client : kernel();
  const failure = await signalSurvivors(client, killer, id, target, listed);
  if (!failure) return;
  const after = await runRows(await procs(), id, target);
  if (!after || listed.some((row) => after.some((entry) => entry.pid === row.pid)))
    throw new Error(messageOf(failure));
}

async function stopOwned(ctx, id) {
  const { listed, held, runs, kernel, remember, tell, now, inherited } = ctx;
  if (inherited.has(id) && (await attach(ctx, id)) === undefined)
    throw new Error(RUN_ERRORS.unseen);
  const record = listed().find((entry) => entry.approval.id === id);
  if (record?.run?.survivors?.length && !liveRun(record.run)) return stopSurvivors(ctx, record);
  if (!record?.run || (record.run.state !== 'running' && record.run.state !== 'starting'))
    throw new Error("This request isn't running.");
  const tracked = runs.get(id);
  const pgid = tracked?.pgid ?? held.get(id)?.pgid;
  if (record.run.state === 'starting' && !validPgid(pgid)) {
    held.set(id, { ...(held.get(id) ?? {}), stop: true });
    return;
  }
  const mine = takeEndTell(held, id);
  runs.delete(id);
  try {
    await signalGroup(kernel(), pgid);
  } catch (error) {
    held.set(id, { ...(held.get(id) ?? {}), endTold: false, pgid });
    runs.set(id, tracked ?? { pgid });
    remember(
      { ...record, run: { ...record.run, state: 'running', error: messageOf(error) } },
      { pgid }
    );
    const already = await peekEnded(tracked?.ended);
    if (already?.exit && takeEndTell(held, id)) {
      const endedAt = now();
      const status = already.exit.status === undefined ? {} : { status: already.exit.status };
      const signal = already.exit.signal ? { signal: already.exit.signal } : {};
      const next = {
        ...record,
        run: {
          ...record.run,
          state: 'done',
          endedAt,
          ...status,
          ...signal,
          error: messageOf(error),
        },
      };
      remember(next, { pgid });
      runs.delete(id);
      const replay = held.get(id)?.replay;
      void tell(
        endNotice(
          next,
          { stdout: next.run.stdout, stderr: next.run.stderr },
          { ...already.exit, endedAt },
          { replay }
        )
      );
    }
    throw new Error(messageOf(error));
  }
  const { error: _error, ...clean } = record.run;
  const endedAt = now();
  const next = { ...record, run: { ...clean, state: 'stopped', endedAt } };
  remember(next);
  const replay = held.get(id)?.replay;
  const paths = {
    stdout: next.run.stdout,
    stderr: next.run.stderr,
  };
  if (mine)
    void tell(endNotice(next, paths, { endedAt, stopped: true }, { replay, stopped: true }));
}

export const APPROVALS_LAYOUT = { side: 'right', open: [] };

function withRunnable(record, held, gatesOf, now) {
  if (
    record.state !== 'unanswered' ||
    record.reason !== 'timeout' ||
    record.approval.kind !== 'sudo'
  )
    return record;
  return {
    ...record,
    runnable: runnable(record, now(), gatesOf(held.get(record.approval.id)?.replay)),
  };
}

function safely(procs) {
  return async () => {
    try {
      return await procs();
    } catch {
      return null;
    }
  };
}

const watching = ({ procs, ...given }) => ({
  ...given,
  procs: safely(procs),
  inherited: new Set(),
  attaching: new Map(),
  lingering: new Set(),
});

function replaysOf(held, records) {
  return records.flatMap((record) => {
    const replay = held.get(record.approval.id)?.replay;
    return replay ? [replay] : [];
  });
}

function keepReplays(held, past, replays) {
  if (!Array.isArray(replays)) return;
  for (const given of replays) {
    const record = past.find((entry) => entry.approval.id === biosApprovalId(given?.id));
    const replay = record && sameAsk(record.approval, given);
    if (replay) held.set(record.approval.id, { ...(held.get(record.approval.id) ?? {}), replay });
  }
}

export function hostApprovals({
  kernel,
  attach: attachClient = attachKernel,
  runner = () => ({ by: 'you' }),
  deliver = null,
  debug = globalThis,
  warn = (...args) => console.warn(...args),
  ...rest
} = {}) {
  const notices = [];
  const answers = [];
  let missingWarned = false;
  let undeliveredWarned = false;
  const lick = async (notice) => {
    notices.push(notice);
    if (debug.sliccKernelDebug === true) {
      debug.sliccApprovalRunNotices = notices;
      debug.sliccApprovalRunNoticeAnswers = answers;
    }
    if (typeof deliver !== 'function') {
      if (!missingWarned) {
        missingWarned = true;
        warn('approval run notice: no deliver callback (agent approvalRunNotice unavailable)');
      }
      return;
    }
    let result;
    try {
      result = await deliver(notice);
      const older = withoutArgv(notice, result);
      if (older) result = await deliver(older);
    } catch (error) {
      answers.push({
        id: notice?.id,
        phase: notice?.phase,
        delivered: false,
        reason: String(error?.message ?? error),
      });
      if (!undeliveredWarned) {
        undeliveredWarned = true;
        warn(`approval run notice: ${error?.message ?? error}`);
      }
      return;
    }
    answers.push({
      id: notice?.id,
      phase: notice?.phase,
      delivered: result?.delivered === true,
      ...(result?.reason ? { reason: result.reason } : {}),
    });
    if (result?.delivered === false && !undeliveredWarned) {
      if (quietUndelivered(result.reason)) return;
      undeliveredWarned = true;
      warn(`approval run notice: ${result.reason ?? 'not delivered'}`);
    }
  };
  let procs = null;
  const kernelProcs = () => {
    const live = kernel?.();
    if (!live) return null;
    procs ??= Promise.resolve(live.connect())
      .then((port) => attachClient(port))
      .catch((error) => {
        procs = null;
        throw error;
      });
    return procs;
  };
  const folder = async (replay, dir) => {
    const live = kernel();
    const port = await live.connect?.();
    const client = port && (await attachClient(port));
    try {
      await ensureDir(client ?? live, replay.user, dir, client && runTags(replay));
    } finally {
      await client?.close?.();
    }
  };
  const approvals = createApprovals({ kernel, procs: kernelProcs, folder, lick, runner, ...rest });
  if (debug.sliccKernelDebug === true) {
    debug.sliccApprovals = approvals;
    debug.sliccApprovalRunNotices = notices;
    debug.sliccApprovalRunNoticeAnswers = answers;
  }
  return approvals;
}

export function createApprovals({
  channel = new BroadcastChannel(CHANNEL),
  kernel = () => null,
  procs = () => null,
  folder = (replay, dir) => ensureDir(kernel(), replay.user, dir),
  lick = null,
  runner = () => ({ by: 'you' }),
  maxAgeMinutes = DEFAULT_MAX_AGE,
  pollMs = RUN_POLL_MS,
  now = Date.now,
  nameOf = itself,
  marks = () => false,
} = {}) {
  const events = emitter();
  const waiting = new Map();
  const held = new Map();
  const mine = new Set();
  const runs = new Map();
  const watch = watching({ folder, procs, pollMs });
  let shown = [];
  let past = [];
  let owning = false;

  const gatesOf = (replay) => ({
    maxAgeMinutes: typeof maxAgeMinutes === 'function' ? maxAgeMinutes() : maxAgeMinutes,
    kernel: kernelGate(kernel()),
    marks: marks(),
    replay,
  });
  const listed = () =>
    [...(owning ? past.map((record) => withRunnable(record, held, gatesOf, now)) : past)].sort(
      (a, b) => b.approval.createdAt - a.approval.createdAt
    );
  const publishHistory = () => {
    const records = listed();
    events.emit('history', records);
    if (owning) channel.postMessage({ history: records, replays: replaysOf(held, records) });
    return records;
  };
  const show = (list) => {
    shown = list;
    events.emit('approvals', shown);
  };
  const remember = (record, extra = {}) => {
    const id = record.approval.id;
    const previous = past.findIndex((entry) => entry.approval.id === id);
    const next = { ...record };
    past =
      previous >= 0
        ? past.map((entry, index) => (index === previous ? next : entry))
        : [next, ...past];
    if (extra.replay !== undefined || held.has(id)) {
      const prior = held.get(id) ?? {};
      const replay = extra.replay !== undefined ? { replay: extra.replay } : {};
      const pgid = extra.pgid !== undefined ? { pgid: extra.pgid } : {};
      held.set(id, { ...prior, ...replay, ...pgid });
    }
    publishHistory();
    return next;
  };
  const end = (id, reason) => {
    if (!shown.some((item) => item.id === id)) return;
    show(shown.filter((item) => item.id !== id));
    const decided = mine.delete(id);
    if (!decided || reason !== 'answered') events.emit('ended', { id, reason });
  };
  const publish = () => {
    show([...waiting.values()].map(({ item }) => item));
    channel.postMessage({ list: shown });
  };
  const offers = (id, decision) => decision !== 'always' || waiting.get(id)?.item.always === true;
  const noticeChain = new Map();
  const tell = (event) => {
    const run = async () => {
      if (typeof lick === 'function')
        try {
          await lick(event);
        } catch {}
    };
    const id = event?.id;
    if (typeof id !== 'string' || !id) return run();
    const prior = noticeChain.get(id) ?? Promise.resolve();
    const next = prior.catch(() => {}).then(run);
    noticeChain.set(id, next);
    void next.finally(() => {
      if (noticeChain.get(id) === next) noticeChain.delete(id);
    });
    return next;
  };
  const { heard } = events;
  const ctx = { listed, held, gatesOf, remember, heard, kernel, runner, runs, tell, now, ...watch };
  const settle = settler({ waiting, heard, remember, end, channel, publish, now });
  const wait = (item, signal, replay = null) =>
    new Promise((resolve) => {
      const entry = { item, resolve, replay, publishing: true, held: null };
      waiting.set(item.id, entry);
      if (replay) held.set(item.id, { replay });
      const shown = heard(() => {
        remember({ approval: item, state: 'pending' }, { replay });
        publish();
      });
      entry.publishing = false;
      const stop = () =>
        settle(item.id, 'deny', signal.reason === 'expired' ? 'expired' : 'withdrawn');
      if (!shown) settle(item.id, 'deny', 'withdrawn');
      else if (signal?.aborted) stop();
      else if (entry.held) settle(item.id, ...entry.held);
      else signal?.addEventListener('abort', stop);
    });

  channel.onmessage = ({ data }) => {
    if (owning && data?.hello) {
      publish();
      publishHistory();
    } else if (owning && data?.decide && offers(data.decide.id, data.decide.decision))
      settle(data.decide.id, data.decide.decision, 'answered');
    else if (owning && data?.run) void runOwned(ctx, data.run.id).catch(() => undefined);
    else if (owning && data?.stopRun) void stopOwned(ctx, data.stopRun.id).catch(() => undefined);
    else if (!owning && data?.list) show(data.list);
    else if (!owning && data?.ended) end(data.ended.id, data.ended.reason);
    else if (!owning && data?.history) {
      past = data.history;
      keepReplays(held, past, data.replays);
      events.emit('history', past);
    }
  };
  channel.postMessage({ hello: true });

  return {
    port: {
      on: events.on,
      list: () => shown,
      history: () => listed(),
      async decide(id, decision) {
        const item = shown.find((entry) => entry.id === id);
        if (decision === 'always' && item?.always !== true)
          throw new Error("Always isn't offered for this request.");
        mine.add(id);
        if (owning) settle(id, decision, 'answered');
        else channel.postMessage({ decide: { id, decision } });
      },
      async run(id) {
        if (owning) return runOwned(ctx, id);
        channel.postMessage({ run: { id } });
        for (let i = 0; i < 100; i += 1) {
          await new Promise((resolve) => setTimeout(resolve, 0));
          if (listed().find((entry) => entry.approval.id === id)?.run) return;
        }
        throw new Error('Run now did not start.');
      },
      async stopRun(id) {
        if (owning) return stopOwned(ctx, id);
        channel.postMessage({ stopRun: { id } });
      },
    },
    own() {
      owning = true;
      for (const record of past) inherit(ctx, record);
      publish();
      publishHistory();
      keepAdopting(ctx);
    },
    async adopt() {
      await adoptAll(ctx);
    },
    async approve(req, { signal } = {}) {
      const denied = noSudo(req);
      if (denied) return denied;
      return wait(approval(req, nameOf), signal, replayOf(req)).then((decision) => {
        if (decision !== 'once') return 'deny';
        return req.timestamp === true ? { answer: 'once', timestamp: true } : 'once';
      });
    },
    async askTray(request, { timers = globalThis } = {}) {
      const item = trayApproval(request);
      const ended = new AbortController();
      const timer = timers.setTimeout(() => ended.abort('expired'), TRAY_WAIT);
      const gone = () => ended.abort('withdrawn');
      request.signal?.addEventListener('abort', gone);
      if (request.signal?.aborted) gone();
      try {
        return (await wait(item, ended.signal)) === 'once';
      } finally {
        timers.clearTimeout(timer);
        request.signal?.removeEventListener('abort', gone);
      }
    },
  };
}

export function routeSudo({
  agent,
  judges = () => false,
  namesGuests = () => false,
  fallback,
  where = () => undefined,
  debug = globalThis,
}) {
  return async (req, options = {}) => {
    const denied = noSudo(req);
    if (denied) return denied;
    const stand = debug.sliccKernelDebug === true ? debug.sliccSudoAgent : undefined;
    const owner = stand ?? agent();
    const takes = fromGuest(req) ? namesGuests : judges;
    if (typeof owner?.approve !== 'function' || !(stand ?? takes())) return fallback(req, options);
    const place = where(req);
    try {
      return await owner.approve(req, {
        signal: options.signal,
        ...(place ? { where: place } : {}),
      });
    } catch (error) {
      if (error?.code === 'EAGAIN') return fallback(req, options);
      return 'deny';
    }
  };
}

export function mergeApprovalsPorts(host, agent) {
  const pick = (id) => {
    if (host.history?.().some((entry) => entry.approval.id === id)) return host;
    if (agent.history?.().some((entry) => entry.approval.id === id)) return agent;
    return null;
  };
  const history = () => {
    const hostRows = host.history?.() ?? [];
    const agentRows = agent.history?.() ?? [];
    return [...hostRows, ...agentRows].sort((a, b) => b.approval.createdAt - a.approval.createdAt);
  };
  const run = (id) => {
    const port = pick(id);
    if (!port?.run) throw new Error("This request isn't here.");
    return port.run(id);
  };
  const stopRun = (id) => {
    const port = pick(id);
    if (!port?.stopRun) throw new Error("This request isn't running.");
    return port.stopRun(id);
  };
  return { history, run, stopRun };
}
