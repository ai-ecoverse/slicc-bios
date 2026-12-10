import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';

const CAP = 1024;

function recoveryRecorder(token, destination, cap) {
  const state = { token, channels: 0, pairs: 0, next: 0, rows: [], incomplete: false };
  globalThis.sliccRecoveryEvidence = state;
  const selected = new Set([
    'Target.getTargets',
    'Target.getTargetInfo',
    'Target.attachToTarget',
    'Target.detachFromTarget',
    'Target.targetInfoChanged',
    'Target.detachedFromTarget',
    'Page.getFrameTree',
    'Page.enable',
    'Page.navigate',
    'Page.frameNavigated',
    'Page.frameStartedNavigating',
    'Page.loadEventFired',
    'Network.loadingFailed',
  ]);
  const reasons = new Map([
    ["slicc: refused: target is on seven's origin", 'origin-refusal'],
    [
      'slicc: refused: this page or frame is protected and cannot be read or controlled.',
      'bios-protected',
    ],
  ]);
  function tap(connection, side, channel, sessions) {
    const send = Object.getOwnPropertyDescriptor(connection, 'send');
    const incoming = Object.getOwnPropertyDescriptor(connection, 'onmessage');
    if (
      !send?.writable ||
      typeof send.value !== 'function' ||
      !incoming?.configurable ||
      !incoming.writable
    )
      return false;
    const pending = new Map();
    const record = (direction, text) => {
      try {
        const m = JSON.parse(text);
        if (!m || typeof m !== 'object') return;
        const hasId = Number.isSafeInteger(m.id);
        const reply = direction === 'receive' && !m.method && hasId;
        if (m.sessionId !== undefined && typeof m.sessionId !== 'string') return;
        const key = JSON.stringify([m.sessionId, m.id]);
        const sent = reply && pending.get(key);
        if (reply) pending.delete(key);
        if (direction === 'send') {
          if (!hasId) return;
          if (pending.has(key) || pending.size >= cap) state.incomplete = true;
          if (pending.size < cap)
            pending.set(key, selected.has(m.method) ? { seq: state.next, method: m.method } : null);
        }
        if (!selected.has(sent ? sent.method : m.method)) return;
        if (m.sessionId !== undefined && !sessions.has(m.sessionId)) {
          if (sessions.size >= cap) return void (state.incomplete = true);
          sessions.set(m.sessionId, sessions.size + 1);
        }
        const method = sent ? sent.method : m.method;
        const seq = state.next++;
        const result = m.result;
        state.rows[seq % cap] = {
          seq,
          at: Date.now(),
          side,
          channel,
          direction,
          method,
          session: sessions.get(m.sessionId) ?? 0,
          id: Number.isSafeInteger(m.id) ? m.id : undefined,
          request: sent ? sent.seq : undefined,
          destination:
            direction === 'send' && method === 'Page.navigate' && m.params?.url === destination,
          error: m.error ? (reasons.get(m.error.message) ?? 'other-error') : undefined,
          target:
            reply && method === 'Target.getTargetInfo' && !m.error
              ? {
                  page: result?.targetInfo?.type === 'page',
                  errorPage: result?.targetInfo?.url === 'chrome-error://chromewebdata/',
                }
              : undefined,
          tree:
            reply && method === 'Page.getFrameTree' && !m.error
              ? {
                  root: !!result?.frameTree?.frame?.id,
                  loader: !!result?.frameTree?.frame?.loaderId,
                  errorPage: result?.frameTree?.frame?.url === 'chrome-error://chromewebdata/',
                  failedUrl: !!result?.frameTree?.frame?.unreachableUrl,
                }
              : undefined,
          navigation:
            reply && method === 'Page.navigate' && !m.error
              ? {
                  frame: !!result?.frameId,
                  loader: !!result?.loaderId,
                  errorText: !!result?.errorText,
                  download: result?.isDownload === true,
                }
              : undefined,
        };
      } catch {
        state.incomplete = true;
      }
    };
    const observe = (callback) =>
      typeof callback !== 'function'
        ? callback
        : function (...args) {
            record('receive', args[0]);
            return Reflect.apply(callback, this, args);
          };
    let receive = observe(incoming.value);
    Object.defineProperty(connection, 'onmessage', {
      configurable: true,
      enumerable: incoming.enumerable,
      get() {
        return receive;
      },
      set(callback) {
        receive = observe(callback);
      },
    });
    connection.send = function (...args) {
      record('send', args[0]);
      return Reflect.apply(send.value, this, args);
    };
    return true;
  }
  return (guard, connection, ...options) => {
    if (options[2]?.kind !== 'extension') return guard(connection, ...options);
    const channel = ++state.channels;
    const sessions = new Map();
    const observe = (object, side) => {
      try {
        return tap(object, side, channel, sessions);
      } catch {
        return false;
      }
    };
    const tapped = observe(connection, 'extension');
    const guarded = guard(connection, ...options);
    if (tapped && observe(guarded, 'cli')) state.pairs++;
    else state.incomplete = true;
    return guarded;
  };
}

export function recoverySource(source, token, destination) {
  const site = 'return guardProtected(\n      await open(),';
  if (source.includes('recordRecovery') || source.split(site).length !== 2) return null;
  return (
    source.replace(site, site.replace('guardProtected(', 'recordRecovery(guardProtected,')) +
    '\nconst recordRecovery = (' +
    recoveryRecorder.toString() +
    ')(' +
    JSON.stringify(token) +
    ',' +
    JSON.stringify(destination) +
    ',' +
    CAP +
    ');\n'
  );
}

export function recoveryBranch(rows, incomplete) {
  if (incomplete) return { branch: 'incomplete recovery trace' };
  const matches = rows.filter((r) => r.side === 'cli' && r.destination);
  if (!matches.length) return { branch: 'recovery destination request not observed' };
  if (matches.length !== 1) return { branch: 'ambiguous recovery destination request' };
  const [call] = matches;
  const reply = rows.find((r) => r.request === call.seq);
  const sends = rows.filter(
    (r) =>
      r.channel === call.channel &&
      r.side === 'extension' &&
      r.destination &&
      r.session === call.session &&
      r.id === call.id &&
      r.seq > call.seq &&
      (!reply || r.seq < reply.seq)
  );
  if (sends.length > 1) return { branch: 'ambiguous extension navigation' };
  const backend = sends.length ? rows.find((r) => r.request === sends[0].seq) : undefined;
  const outcome = (r) =>
    !r
      ? 'not observed'
      : (r.error ??
        (r.navigation?.frame &&
        r.navigation.loader &&
        !r.navigation.errorText &&
        !r.navigation.download
          ? 'frame and loader'
          : 'other reply'));
  return {
    branch: 'matched recovery navigation',
    channel: call.channel,
    extensionSendEntered: !!sends.length,
    extensionReply: outcome(backend),
    publicReply: outcome(reply),
  };
}

export function recoveryUrl(value) {
  if (typeof value !== 'string') return undefined;
  if (!value) return value;
  try {
    const url = new URL(value);
    if (url.origin === 'null') return `${url.protocol}//`;
    return `${url.origin}${/^\/recovery-(seed|hop|destination)\.html$|^\/vault$/.test(url.pathname) ? url.pathname : ''}`;
  } catch {
    return 'opaque';
  }
}

export async function recoveryEvidence(real, page, destination) {
  const raw = [];
  const workers = new Set();
  const stop = real.cdp.on(({ method, params = {} }) => {
    if (raw.length >= 64) return;
    const info = params.targetInfo;
    if (info?.type === 'service_worker' && info.url?.startsWith('chrome-extension:')) {
      workers.add(info.targetId);
      raw.push({ at: Date.now(), method, targetId: info.targetId, type: info.type });
    }
    if (method === 'Target.targetDestroyed' && workers.has(params.targetId))
      raw.push({ at: Date.now(), method, targetId: params.targetId });
    if (method === 'Page.frameNavigated' && params.frame && !params.frame.parentId) {
      const { id, loaderId, url, securityOrigin, unreachableUrl } = params.frame;
      raw.push({
        at: Date.now(),
        method,
        frame: {
          id,
          loaderId,
          url: recoveryUrl(url),
          securityOrigin: recoveryUrl(securityOrigin),
          unreachableUrl: recoveryUrl(unreachableUrl),
        },
      });
    }
    if (method === 'Network.loadingFailed' && params.type === 'Document') {
      const { errorText } = params;
      raw.push({
        at: Date.now(),
        method,
        errorText:
          errorText && (/^net::ERR_[A-Z_]+$/.test(errorText) ? errorText : 'navigation-error'),
      });
    }
  });
  const token = randomUUID();
  let setup = 'source unavailable';
  try {
    const source = await readFile(new URL('../../src/seed/cdp.js', import.meta.url), 'utf8');
    const patched = recoverySource(source, token, destination);
    setup = 'guard construction not unique';
    if (patched) {
      setup = 'override unavailable';
      real.overrides.set('/seed/cdp.js', patched);
      setup = 'configured';
    }
  } catch {}
  return {
    stop,
    async report(scenario) {
      stop();
      const state = await page.evaluate((token) => {
        const observed = globalThis.sliccRecoveryEvidence;
        const state = observed?.token === token ? observed : null;
        const cdp = (document.querySelector('slicc-app')?.model?.updates?.packages?.() ?? []).find(
          (row) => row.package === '@ai-ecoverse/slicc-cdp'
        );
        return {
          loaded: !!state,
          pairs: state?.pairs,
          incomplete: state?.incomplete,
          next: state?.next,
          channels: state?.channels,
          rows: state?.rows ?? [],
          reportedCdpVersion: cdp?.version,
        };
      }, token);
      const rows = (state?.rows ?? []).sort((a, b) => a.seq - b.seq);
      const installed =
        setup === 'configured' && state?.pairs > 0 && state.pairs === state.channels;
      const truncated = (state?.next ?? 0) > CAP;
      const report = {
        scenario,
        observedAt: Date.now(),
        installed,
        configured: setup === 'configured',
        loaded: state?.loaded === true,
        observedPairs: state?.pairs ?? 0,
        installation:
          setup !== 'configured'
            ? setup
            : !state?.loaded
              ? 'override not loaded'
              : !installed
                ? state.channels
                  ? 'extension transport not instrumentable'
                  : 'extension pair not observed'
                : 'observed extension pair',
        channels: state?.channels,
        reportedCdpVersion: state?.reportedCdpVersion,
        truncated,
        incomplete: !!state?.incomplete,
        summary: installed
          ? recoveryBranch(rows, state.incomplete || truncated)
          : { branch: 'recovery recorder unavailable' },
        rawCapped: raw.length === 64,
        raw,
        rows,
      };
      const { targetInfos } = await real.cdp.send('Target.getTargets');
      report.targetsAfterFailure = targetInfos
        .filter((target) => target.type === 'page' || target.type === 'service_worker')
        .map((target) => ({
          targetId: target.targetId,
          type: target.type,
          url: recoveryUrl(target.url),
        }));
      return report;
    },
  };
}
