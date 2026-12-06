import { protectedHost } from './guard-fixture-targets.mjs';

export const KNOWN = {};
const RECOVERY = new Set(['reload', 'blank', 'close', 'attachRedacted']);
const unmet = (items) =>
  items.every((item) => /^[A-Za-z]+: got (?:false|undefined), want true$/.test(item));
const ABSENT = new Set(['listRedacted', 'infoRedacted']);
const errorPages = [
  'C8.protected-error-page',
  'C8.protected-error-page.query',
  'C8.protected-error-page.fragment',
];
const historyWhy = (close) =>
  ['infoRedacted', 'listRedacted', 'reload', 'blank', ...(close ? ['close'] : []), 'attachRedacted']
    .map((check) => `${check}: got false, want true`)
    .join('; ');
export const LINK = {
  'slicc-cli#914 (fail-closed)': {
    ids: [
      ...errorPages,
      'C8.protected-document-restore',
      'C8.protected-error-page-sticky',
      'C8.protected-error-page-sticky.query',
      'C8.protected-error-page-sticky.fragment',
    ],
    accepts: (row, bundledCli) =>
      bundledCli === '1.83.10' &&
      row.target === 'seven' &&
      ['prompt', 'lagging'].includes(row.variant) &&
      row.control === 'pass' &&
      row.live === 'pass' &&
      row.errors?.length === 0 &&
      row.observations?.guarded?.fullURL === false &&
      row.why === historyWhy(errorPages.includes(row.id)),
  },
};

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

export function known(row, { listed = false, bundledCli } = {}) {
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
