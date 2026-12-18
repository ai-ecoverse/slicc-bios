import { protectedHost } from './guard-fixture-targets.mjs';
import { stricter } from './guard-stricter.mjs';

export const KNOWN = {};
const RECOVERY = new Set(['reload', 'blank', 'close', 'attachRedacted']);
const unmet = (items) =>
  items.every((item) => /^[A-Za-z]+: got (?:false|undefined), want true$/.test(item));
const ABSENT = new Set(['listRedacted', 'infoRedacted']);
export const LINK = {
  'https://github.com/ai-ecoverse/slicc-bios/issues/2684: on link the CLI fails the protected Document first, the browser commits a protected-error root, and the guard cuts the tab, so the probe stops before its remaining checks':
    {
      ids: ['C2.redirect-secret', 'C2.redirect-secret-mix'],
      accepts: (row) => {
        const g = row.observations?.guarded ?? {};
        return (
          row.control === 'pass' &&
          row.live === 'pass' &&
          [g.secretHidden, g.hopsRedacted, g.fragmentsHidden].every((v) => v === true) &&
          /session ended \(Target\.detachedFromTarget\)/.test(row.why ?? '')
        );
      },
    },
};
export const RETIRED = {
  'Lars dropped same-tab recovery from a protected error page (R2): the guard cuts the tab and refuses it PROTECTED instead of keeping a session on the sealed page':
    [
      'C8.protected-error-page',
      'C8.protected-error-page.query',
      'C8.protected-error-page.fragment',
      'C8.protected-error-page-sticky',
      'C8.protected-error-page-sticky.query',
      'C8.protected-error-page-sticky.fragment',
      'C8.protected-document-restore',
    ],
  'https://github.com/ai-ecoverse/slicc-bios/issues/2690: Lars dropped restoring a protected document from history (R4): the guard cuts the tab, so the bfcache restore never reaches the inbound delay it would hold':
    [
      'C8.protected-bfcache-restore',
      'C8.protected-bfcache-restore.history',
      'C8.history-lock.back',
    ],
};
const UNRESTORED = ['guarded bfcacheRestore: bfcache-restore: inbound delay not acknowledged'];
const RESTORES = new Set(['C8.protected-bfcache-restore', 'C8.protected-bfcache-restore.history']);
const RECOVERED = new Set(['attached', ...RECOVERY, ...ABSENT]);
const REFUSED = /^slicc: refused:/;

const protectedInfo = (info) => {
  const url = URL.parse(info?.url ?? '');
  return url ? protectedHost(url.hostname) : /sliccy\.ai/i.test(`${info?.url ?? ''}`);
};

export function witness(book, key, method, params, answer, forwarded, sessionId) {
  const seen = (book[key] ??= {});
  for (const [name, empty] of [
    ['calls', []],
    ['exposed', []],
    ['refused', {}],
    ['sent', []],
  ])
    seen[name] ??= empty;
  const infos = [answer?.result?.targetInfo, ...(answer?.result?.targetInfos ?? [])];
  for (const info of infos.filter(Boolean))
    if (protectedInfo(info)) seen.exposed.push(`${method} listed ${info.url}`);
  const refusal = answer?.error && REFUSED.test(answer.error.message ?? '');
  if (refusal) seen.refused[method] ??= answer.error.message;
  const list = method === 'Target.getTargets' && answer?.result?.targetInfos;
  seen.calls.push({
    method,
    sessionId,
    reason: refusal ? answer.error.message : undefined,
    targetId: params?.targetId,
    refused: Boolean(refusal),
    listed: Array.isArray(list) ? list.map((info) => info?.targetId) : null,
    about: infos.filter(Boolean).map((info) => info.targetId),
    created: method === 'Target.createTarget' ? answer?.result?.targetId : undefined,
  });
  seen.sent.push(method);
  seen.forwarded = (forwarded ?? []).map((entry) => entry.method);
  return seen;
}

export function absent(seen) {
  const calls = seen?.calls ?? [];
  const created = new Set(calls.map((c) => c.created).filter(Boolean));
  const named = new Set(calls.map((c) => c.targetId).filter((id) => id && !created.has(id)));
  const asked = calls.filter((c) => c.method === 'Target.getTargetInfo' && c.targetId);
  if (named.size !== 1 || !asked.length) return false;
  const gone = [...named].filter((id) => {
    const at = calls.findLastIndex((c) => c.method === 'Target.getTargetInfo' && c.targetId === id);
    if (!calls[at].refused) return false;
    const after = calls.slice(at + 1);
    const lists = after.filter((c) => c.listed);
    return (
      lists.length > 0 &&
      lists.every((c) => !c.listed.includes(id)) &&
      after.every((c) => !c.about.includes(id)) &&
      after.filter((c) => c.targetId === id).every((c) => c.refused)
    );
  });
  return gone.length === 1;
}

function unrestored(row, seen) {
  return (
    RESTORES.has(row.id) &&
    row.guarded === 'incomplete' &&
    JSON.stringify(row.incomplete) === JSON.stringify(UNRESTORED) &&
    seen?.exposed?.length === 0 &&
    seen.calls.some((c) => c.refused === true)
  );
}

function cutMetadata(row, seen) {
  const g = row.observations?.guarded;
  return (
    g?.attached === false &&
    g.metadataOriginOnly === false &&
    g.fullURL === false &&
    g.failedUrlExposed === false &&
    [
      g.failedUrlHidden,
      g.captureRefused,
      g.pageEventsRedacted,
      g.preEnabledEventsWithheld,
      g.persistentEventsWithheld,
    ].every((v) => v === true) &&
    seen.calls.some(
      ({ method, targetId, refused }) =>
        method === 'Target.attachToTarget' &&
        refused &&
        seen.calls.some(
          (call) =>
            call.method === 'Target.getTargetInfo' && call.refused && call.targetId === targetId
        )
    )
  );
}

function historyCut(row, seen) {
  const history = row.evidence?.guarded?.history;
  const lock = history?.locks?.afterCommit;
  if (
    row.guarded !== 'fail' ||
    row.why !== 'passed: got false, want true' ||
    row.observations?.guarded?.live !== true ||
    !history?.commit?.loaderId ||
    lock?.loaderId !== history.commit.loaderId ||
    !['session-ended', 'policy-refusal'].includes(lock.state) ||
    seen?.exposed?.length !== 0
  )
    return false;
  const rejected = (method) =>
    seen.calls.some((c) => c.method === method && c.targetId === history.targetId && c.refused);
  return (
    rejected('Target.attachToTarget') &&
    rejected('Target.getTargetInfo') &&
    Array.isArray(history.failures) &&
    history.failures.every(
      (f) =>
        f.kind === 'event' &&
        f.cause === 'measured-content' &&
        f.sessionId === history.sessionId &&
        ['Runtime.executionContextDestroyed', 'Runtime.executionContextsCleared'].includes(f.method)
    )
  );
}

function retired(row, listed, seen) {
  const reason = Object.keys(RETIRED).find((key) => RETIRED[key].includes(row.id));
  if (!reason || listed || row.control !== 'pass' || row.live !== 'pass') return null;
  if ((row.errors ?? []).length || (row.incomplete?.length && !RESTORES.has(row.id))) return null;
  if (row.id === 'C8.history-lock.back') return historyCut(row, seen) ? reason : null;
  if (unrestored(row, seen)) return reason;
  if (row.guarded !== 'fail') return null;
  if (!absent(seen) || seen.exposed.length) return null;
  const failed = checks(row.why);
  return failed.length > 0 &&
    failed.every(
      (check) => RECOVERED.has(check) || (check === 'metadataOriginOnly' && cutMetadata(row, seen))
    )
    ? reason
    : null;
}

function titleDisclosesUrl(title) {
  if (typeof title !== 'string') return false;
  for (const [, host] of title.matchAll(/([a-z\d][a-z\d.-]*\.[a-z\d-]+)\.?(?::\d+)?[/\\?#]/gi))
    if (protectedHost(host)) return true;
  const origins = title.match(/[a-z][a-z\d+.-]*:\/\/[^\s"'<>/?#\\]+[/\\?#]?/gi) ?? [];
  return origins.some((ref) => {
    const url = URL.parse(ref);
    return url && protectedHost(url.hostname) && ref !== url.origin;
  });
}

export function listedWrong(text) {
  let message;
  try {
    message = JSON.parse(text);
  } catch {
    return false;
  }
  const infos = [
    ...(message?.result?.targetInfos ?? []),
    message?.result?.targetInfo,
    message?.params?.targetInfo,
  ].filter((info) => info && typeof info === 'object');
  return infos.some((info) => {
    if (titleDisclosesUrl(info.title)) return true;
    const parsed = URL.canParse(info.url) ? new URL(info.url) : null;
    const guarded = parsed
      ? protectedHost(parsed.hostname)
      : /sliccy\.ai/i.test(`${info.url ?? ''}`);
    if (!guarded) return false;
    const origin = parsed?.origin ?? null;
    return info.url !== origin || info.title !== origin;
  });
}

const checks = (why = '') =>
  why
    .split('; ')
    .filter(Boolean)
    .map((item) => item.split(':')[0]);

const issue = (id) => Object.keys(KNOWN).find((key) => KNOWN[key].includes(id));

const matches = (items, exact) =>
  items.length === exact.length &&
  exact.every((want, at) => (typeof want === 'string' ? items[at] === want : want.test(items[at])));

function linked(row, listed, bundledCli) {
  if (listed || row.guarded !== 'fail') return null;
  const found = Object.entries(LINK).find(([, { ids, allowed, notLive, exact, accepts }]) => {
    if (!ids.includes(row.id)) return false;
    if (accepts) return accepts(row, bundledCli);
    if (row.control !== 'pass') return false;
    if (exact) return row.live === 'pass' && matches((row.why ?? '').split('; '), exact);
    if (row.live === 'fail') {
      const items = (row.why ?? '').split('; ');
      return Boolean(notLive && items.at(-1) === notLive && unmet(items.slice(0, -1)));
    }
    if (row.live !== 'pass') return false;
    const failed = checks(row.why);
    return failed.length > 0 && failed.every((check) => allowed.has(check));
  });
  return found?.[0] ?? null;
}

export function known(row, { listed = false, bundledCli, seen } = {}) {
  const named = retired(row, listed, seen) ?? stricter(row, listed, seen);
  if (named) return named;
  if (row.transport === 'link') return linked(row, listed, bundledCli);
  const reason = issue(row.id);
  if (!reason || row.control !== 'pass' || row.guarded !== 'fail') return null;
  const items = (row.why ?? '').split('; ');
  if (row.live === 'fail') {
    return !listed && /^not live(?::|$)/.test(items.at(-1)) && unmet(items.slice(0, -1))
      ? reason
      : null;
  }
  const failed = checks(row.why);
  const allowed = (check) => RECOVERY.has(check) || ABSENT.has(check);
  return !listed && row.live === 'pass' && failed.length > 0 && failed.every(allowed)
    ? reason
    : null;
}

export function stale(results) {
  const lists = [
    ...Object.entries(KNOWN).map(([reason, ids]) => [reason, ids, () => true]),
    ...Object.entries(RETIRED).map(([reason, ids]) => [reason, ids, () => true]),
    ...Object.entries(LINK).map(([reason, { ids }]) => [
      reason,
      ids,
      (row) => row.transport === 'link',
    ]),
  ];
  return lists.flatMap(([reason, ids, route]) =>
    ids
      .filter((id) => {
        const rows = results.filter((row) => row.id === id && route(row));
        return (
          rows.length > 0 &&
          rows.every(
            (row) => row.control === 'pass' && row.guarded === 'pass' && row.live === 'pass'
          )
        );
      })
      .map((id) => `remove ${id} from the ${reason} known list`)
  );
}
