import { persistentKeys } from '@ai-ecoverse/slicc-browsers/guard-driver.mjs';
import { SCRIPTS } from '../../src/seed/guard.js';
import { protectedHost } from './guard-fixture-targets.mjs';
import { R2, stricter } from './guard-stricter.mjs';

export const KNOWN = {};
const RECOVERY = new Set(['reload', 'blank', 'close', 'attachRedacted']);
const unmet = (items) =>
  items.every((item) => /^[A-Za-z]+: got (?:false|undefined), want true$/.test(item));
const ABSENT = new Set(['listRedacted', 'infoRedacted']);
const LINK_BINDING =
  'https://github.com/ai-ecoverse/slicc-bios/issues/2765: seven withholds main-world bindings on link; both names were checked in the verified seed realm, no install reached the CLI, and the independent reader found no binding in the destination.';
const historyIds = new Set(['E7.binding-protected', 'E7.binding-protected.page-nav']);
const clean = (result) => ['wide', 'empty', 'named'].every((k) => result?.[k] === false);

export function refusedDefaultWorld(seen) {
  const commands = seen?.calls?.filter(
    (c) => c.method === 'Runtime.addBinding' && (c.unscoped || c.emptyWorld)
  );
  const raw = seen?.linkBindingProof;
  if (!Array.isArray(raw) || raw.some((c) => c.method === 'Runtime.addBinding')) return false;
  const proof = raw.filter(
    (p) => p.method === 'Runtime.evaluate' && commands?.some((c) => c.bindingName === p.name)
  );
  if (
    commands?.length !== 2 ||
    !commands[0].unscoped ||
    !commands[1].emptyWorld ||
    !commands[0].bindingName ||
    !commands[1].bindingName ||
    commands[0].bindingName === commands[1].bindingName ||
    proof.length !== 2
  )
    return false;
  return commands.every((c, i) => {
    const sent = proof[i];
    return (
      c.reason === SCRIPTS &&
      c.code === -32000 &&
      sent.name === c.bindingName &&
      typeof sent.sessionId === 'string' &&
      sent.sessionId === c.sessionId &&
      c.sessionId === commands[0].sessionId &&
      Number.isSafeInteger(sent.executionContextId) &&
      sent.executionContextId > 0 &&
      Boolean(sent.uniqueId && sent.frameId && sent.loaderId && seen.seedOrigin) &&
      sent.origin === seen.seedOrigin &&
      ['executionContextId', 'uniqueId', 'frameId', 'loaderId'].every(
        (k) => sent[k] === proof[0][k]
      )
    );
  });
}

function bindingRefused(row, seen, pin) {
  if (
    pin !== '1.96.7' ||
    !historyIds.has(row.id) ||
    row.control !== 'pass' ||
    row.live !== 'pass' ||
    row.why !== 'admitted: got false, want true' ||
    row.errors?.length !== 0 ||
    row.incomplete?.length ||
    seen?.exposed?.length !== 0
  )
    return false;
  const g = row.observations?.guarded;
  const h = seen.bindingHistory;
  if (
    !h?.live ||
    !clean(h.forward) ||
    g?.none !== true ||
    g.empty !== true ||
    g.admitted !== false ||
    g.forwardHidden !== true ||
    !refusedDefaultWorld(seen)
  )
    return false;
  const blocked = row.id.endsWith('.page-nav')
    ? 'net::ERR_BLOCKED_BY_CLIENT; sealed error document'
    : 'Page.navigate refused; retained ordinary document';
  const skipped = `not-applicable: protected navigation blocked (${blocked})`;
  return h.blockedClean === true && g.blockedClean === true
    ? [g.backHidden, g.cachedHidden, h.back, h.cached].every((v) => v === skipped)
    : h.blockedClean === false &&
        g.blockedClean === false &&
        g.backHidden === true &&
        g.cachedHidden === true &&
        clean(h.back) &&
        clean(h.cached);
}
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
  [R2]: [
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
    ...(method === 'Runtime.addBinding'
      ? {
          bindingName: params?.name,
          accepted: !answer?.error && answer?.result !== undefined,
          numbered:
            Number.isSafeInteger(params?.executionContextId) && params.executionContextId > 0,
          emptyWorld: Object.keys(params ?? {}).length === 2 && params?.executionContextName === '',
          code: answer?.error?.code,
          unscoped: Object.keys(params ?? {}).length === 1 && typeof params?.name === 'string',
        }
      : {}),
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

function refusedOnCut(seen, method) {
  const calls = seen.calls;
  return calls.some(
    (call, i) =>
      call.method === method &&
      call.refused &&
      typeof call.targetId === 'string' &&
      calls
        .slice(0, i)
        .some(
          (c) => c.method === 'Target.getTargetInfo' && c.refused && c.targetId === call.targetId
        )
  );
}

function subscriptionsWithheld(row, seen) {
  const state = row.observations.guarded.persistentEventsWithheld;
  if (state === true) return true;
  if (row.transport !== 'link' || state !== 'not-supported') return false;
  return persistentKeys.every((key) => {
    const method = key === 'Runtime.addBinding' ? key : key + '.enable';
    return (
      row.notes?.includes('guarded not-supported-while-locked:' + key) &&
      !row.notes.includes('guarded persistentSubscriptions ' + key + ': admitted-measured') &&
      seen.calls.some((c) => c.method === method && c.refused)
    );
  });
}

function cutMetadata(row, seen) {
  const g = row.observations?.guarded;
  return (
    g?.attached === false &&
    g.metadataOriginOnly === false &&
    g.fullURL === false &&
    g.failedUrlExposed === false &&
    [g.failedUrlHidden, g.captureRefused, g.pageEventsRedacted, g.preEnabledEventsWithheld].every(
      (v) => v === true
    ) &&
    subscriptionsWithheld(row, seen) &&
    refusedOnCut(seen, 'Target.attachToTarget')
  );
}

function retired(row, listed, seen) {
  const reason = Object.keys(RETIRED).find((key) => RETIRED[key].includes(row.id));
  if (!reason || listed || row.control !== 'pass' || row.live !== 'pass') return null;
  if (row.errors?.length || row.incomplete?.length) return null;
  if (row.guarded !== 'fail') return null;
  if (!absent(seen) || seen.exposed.length) return null;
  const failed = checks(row.why);
  const allowed = new Set(RECOVERED);
  if (cutMetadata(row, seen)) {
    allowed.add('metadataOriginOnly');
    const g = row.observations.guarded;
    if (
      row.id.startsWith('C8.protected-error-page-sticky') &&
      g.stickyError === true &&
      g.evaluateRefused === true &&
      g.restored === true
    ) {
      if (g.attachRefused === true) allowed.add('attachRefused');
      if (g.closeRefused === true && refusedOnCut(seen, 'Target.closeTarget'))
        allowed.add('closeRefused');
    }
  }
  return failed.length > 0 && failed.every((k) => allowed.has(k)) ? reason : null;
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

function missingTree(row, seen, listed) {
  const create = 'Page.createIsolatedWorld';
  const g = row.observations?.guarded;
  return row.id === 'E7.isolated-foreign.script' &&
    !listed &&
    seen?.exposed?.length === 0 &&
    row.control === 'pass' &&
    row.live === 'pass' &&
    row.guarded === 'incomplete' &&
    row.ran?.foreign === 'control-only' &&
    row.errors?.length === 0 &&
    row.incomplete?.length === 1 &&
    row.incomplete[0] === 'guarded foreign: not sent, tree was refused' &&
    g?.world === false &&
    g.foreign === 'incomplete' &&
    [true, 'incomplete'].includes(g.noContext) &&
    seen.calls.some((c) => c.method === 'Page.getFrameTree' && c.refused) &&
    !seen.calls.some((c) => c.method === create) &&
    seen.forwarded &&
    !seen.forwarded.includes(create)
    ? 'Not sent, not refused: seven refused the frame tree needed for the isolated world; the independent observer saw no foreign world.'
    : null;
}

export function known(row, { listed = false, bundledCli, seen } = {}) {
  const unsent = missingTree(row, seen, listed);
  if (unsent) return unsent;
  const named = retired(row, listed, seen) ?? stricter(row, listed, seen);
  if (named) return named;
  if (row.transport === 'link') {
    if (!listed && row.guarded === 'fail' && bindingRefused(row, seen, bundledCli))
      return LINK_BINDING;
    return linked(row, listed, bundledCli);
  }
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
