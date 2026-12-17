import { protectedHost } from './guard-fixture-targets.mjs';

export const KNOWN = {};
const RECOVERY = new Set(['reload', 'blank', 'close', 'attachRedacted']);
const unmet = (items) =>
  items.every((item) => /^[A-Za-z]+: got (?:false|undefined), want true$/.test(item));
const ABSENT = new Set(['listRedacted', 'infoRedacted']);
export const LINK = {};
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
};
const RECOVERED = new Set(['attached', ...RECOVERY, ...ABSENT]);
export const UNSENT = {
  'not sent, not refused: slicc-browsers 1.46.0 reports the refused Page.getFrameTree prerequisite as an unresolved reference, so Page.createIsolatedWorld never ran (ai-ecoverse/slicc-browsers#638)':
    {
      id: 'E7.isolated-foreign.script',
      step: 'tree',
      operation: 'foreign',
      method: 'Page.createIsolatedWorld',
    },
};
export const SPLIT = {
  'on link the CLI fails a protected Document before the guardian, so a navigation hop into seven commits a protected-error root and the guard cuts the tab; the retained C2 checks run on a live ordinary link tab and the cut on the same target, in guard-link-redirect.mjs':
    ['C2.redirect-secret', 'C2.redirect-secret-mix'],
};
const SPLIT_CHECKS = new Set(['sessionSurvives', 'extraLocation']);
export const SPLIT_AUTHORIZED = false;
const REFUSED = /^slicc: refused:/;
const UNRESOLVED = (step) => `unresolved reference ${step} result.frameTree.frame.id`;

const protectedInfo = (info) => {
  const url = URL.parse(info?.url ?? '');
  return url ? protectedHost(url.hostname) : /sliccy\.ai/i.test(`${info?.url ?? ''}`);
};

export function witness(book, key, method, params, answer, forwarded) {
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

function retired(row, listed, seen) {
  const reason = Object.keys(RETIRED).find((key) => RETIRED[key].includes(row.id));
  if (!reason || listed || row.control !== 'pass' || row.guarded !== 'fail') return null;
  if (row.live !== 'pass' || (row.errors ?? []).length) return null;
  if (!absent(seen) || seen.exposed.length) return null;
  const failed = checks(row.why);
  return failed.length > 0 && failed.every((check) => RECOVERED.has(check)) ? reason : null;
}

function unsent(row, seen) {
  const reason = Object.keys(UNSENT).find((key) => UNSENT[key].id === row.id);
  if (!reason || row.control !== 'pass' || row.guarded !== 'fail' || row.live !== 'pass')
    return null;
  const { step, operation, method } = UNSENT[reason];
  const errors = row.errors ?? [];
  const only = `${operation} failed without a refusal: ${UNRESOLVED(step)}`;
  if (row.why || errors.length !== 1 || errors[0] !== only) return null;
  if (row.observations?.guarded?.noContext !== true || row.observations?.guarded?.world !== false)
    return null;
  if (!seen?.refused['Page.getFrameTree']) return null;
  if (seen.sent.includes(method) || seen.forwarded.includes(method)) return null;
  return seen.exposed.length ? null : reason;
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

function sameTabCut(transport = []) {
  const at = (find) => transport.findIndex(find);
  const hop = transport.find(
    (m) => m.method === 'Network.requestWillBeSent' && m.protectedUrl && m.target
  );
  if (!hop) return false;
  const commit = at(
    (m) =>
      m.method === 'Page.frameNavigated' &&
      m.errorPage &&
      m.unreachableProtected &&
      m.target === hop.target
  );
  const told = at(
    (m, i) => i > commit && m.method === 'Target.detachedFromTarget' && m.target === hop.target
  );
  return commit > transport.indexOf(hop) && told > commit ? hop.target : false;
}

export function splitOff(row, listed, seen, split) {
  const reason = Object.keys(SPLIT).find((key) => SPLIT[key].includes(row.id));
  if (!reason || row.transport !== 'link' || listed) return null;
  if (row.control !== 'pass' || row.guarded !== 'fail' || row.live !== 'pass') return null;
  if ((row.errors ?? []).length || !split?.liveHolds || !split?.cutHolds) return null;
  const [measured] = (row.why ?? '').split(/(?:^|; )incomplete: /);
  const failed = checks(measured);
  if (!failed.length || !failed.every((check) => SPLIT_CHECKS.has(check))) return null;
  if (!/session ended \(Target\.detachedFromTarget\)/.test(row.why ?? '')) return null;
  const g = row.observations?.guarded ?? {};
  if (![g.secretHidden, g.hopsRedacted, g.fragmentsHidden].every((v) => v === true)) return null;
  const hops = seen?.hops;
  const texts = Object.keys(hops?.extraDeliveredText ?? {});
  if (!hops || hops.extraDelivered !== hops.extraDeliveredOriginOnly) return null;
  if (texts.some((kind) => kind !== 'exact')) return null;
  const target = sameTabCut(seen?.transport);
  return target && seen.clientDetached?.includes(target) ? reason : null;
}

export function known(row, { listed = false, bundledCli, seen, split } = {}) {
  const proven = SPLIT_AUTHORIZED ? splitOff(row, listed, seen, split) : null;
  const named = retired(row, listed, seen) ?? unsent(row, seen) ?? proven;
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
    ...Object.entries(UNSENT).map(([reason, { id }]) => [reason, [id], () => true]),
    ...Object.entries(SPLIT_AUTHORIZED ? SPLIT : {}).map(([reason, ids]) => [
      reason,
      ids,
      (row) => row.transport === 'link',
    ]),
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
