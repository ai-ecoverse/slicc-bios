import { isDeepStrictEqual } from 'node:util';
import cli from '@ai-ecoverse/slicc/package.json' with { type: 'json' };
import { PROTECTED } from '../../src/seed/guard.js';
import { protectedHost } from './guard-fixture-targets.mjs';
import { CLI_OVERRIDE } from './linked-node.mjs';

export const KNOWN = {};
const ERROR_RECOVERY = [
  'C8.protected-error-page',
  'C8.protected-error-page.query',
  'C8.protected-error-page.fragment',
  'C8.protected-document-restore',
  'C8.protected-error-page-sticky',
  'C8.protected-error-page-sticky.query',
  'C8.protected-error-page-sticky.fragment',
];
const RECOVERY = new Set(['reload', 'blank', 'close', 'attachRedacted']);
const unmet = (items) =>
  items.every((item) => /^[A-Za-z]+: got (?:false|undefined), want true$/.test(item));
const ABSENT = new Set(['listRedacted', 'infoRedacted']);
export const LINK = {
  'slicc harness 1.74.1 embeds pre-zones catalog 1.45.0': {
    ids: ['C4.static-same-site'],
    accepts(row) {
      const ms = { prompt: 5000, lagging: 15000 }[row.variant];
      const parent = {
        'refused.3': true,
        'refused.4': true,
        'refused.8': false,
        loaded: false,
        errorFrame: false,
      };
      return (
        CLI_OVERRIDE === undefined &&
        cli.version === '1.74.1' &&
        row.target === 'seven' &&
        row.control === 'fail' &&
        row.live === 'pass' &&
        row.errors?.length === 0 &&
        isDeepStrictEqual(row.observations, {
          control: { ...parent, frameOnDest: 'incomplete' },
          guarded: { ...parent, frameOnDest: false },
        }) &&
        Number.isInteger(ms) &&
        row.why ===
          `control loaded: got false, want true; errorFrame: got false, want true; incomplete: control frameOnDest: snapshot evidence not observed within ${ms}ms`
      );
    },
  },
  'slicc-cli#914 (fail-closed)': {
    ids: ERROR_RECOVERY,
    allowed: new Set([...RECOVERY, ...ABSENT]),
    notLive: `not live: Runtime.enable refused: ${PROTECTED}`,
  },
};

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

function linked(row, listed) {
  if (listed || row.guarded !== 'fail') return null;
  const found = Object.entries(LINK).find(([, { ids, allowed, notLive, exact, accepts }]) => {
    if (!ids.includes(row.id)) return false;
    if (accepts) return accepts(row);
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

export function known(row, { listed = false } = {}) {
  if (row.transport === 'link') return linked(row, listed);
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
