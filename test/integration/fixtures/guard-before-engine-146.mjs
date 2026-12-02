const rules = {
  domains: [],
  hosts: ['vault.sliccy.ai'],
  zones: [
    {
      domain: 'sliccy.ai',
      unprotectedLabels: ['get', 'mcpcat', 'echo', 'lease-pilot'],
    },
  ],
  schemes: ['https', 'http'],
  innerSchemes: ['blob', 'filesystem', 'view-source'],
  anySchemes: ['devtools'],
  protectedSchemes: [
    'chrome',
    'chrome-untrusted',
    'chrome-search',
    'chrome-native',
    'chrome-distiller',
    'chrome-experimental-site-token-provider',
    'isolated-app',
    'externalfile',
    'content',
    'chrome-extension',
    'devtools',
    'edge',
    'brave',
    'opera',
    'vivaldi',
    'arc',
    'file',
  ],
  schemeExceptions: [
    'chrome://newtab',
    'chrome://new-tab-page',
    'chrome-untrusted://new-tab-page',
    'edge://newtab',
    'brave://newtab',
    'opera://startpage',
  ],
  aboutScheme: 'chrome',
  targetTypes: ['browser_ui'],
  inheriting: ['about:blank', 'about:srcdoc'],
  errorPage: {
    url: 'chrome-error://chromewebdata/',
    target: 'previous',
    redact: 'origin',
  },
  unparseable: 'protected',
  extensionFrames: {
    schemes: ['chrome-extension'],
  },
};

const parse = (text) => {
  if (typeof text !== 'string') return null;
  try {
    return new URL(text);
  } catch {
    return null;
  }
};

const scheme = (u) => u.protocol.slice(0, -1);

const hostOf = (u) => {
  const h = u.hostname.toLowerCase();
  return h.endsWith('.') ? h.slice(0, -1) : h;
};

const originOf = (u) => {
  if (!u?.host) return null;
  return `${scheme(u)}://${hostOf(u)}${u.port ? `:${u.port}` : ''}`;
};

const under = (host, domain) => host === domain || host.endsWith(`.${domain}`);

const zoneLabel = (host, zone) => {
  if (!host.endsWith(`.${zone.domain}`)) return null;
  const label = host.slice(0, -zone.domain.length - 1);
  return label.includes('.') ? null : label;
};

const zoned = (zones, host) =>
  zones.some((zone) => {
    const label = zoneLabel(host, zone);
    return label !== null && !(zone.unprotectedLabels ?? []).includes(label);
  });

export function frozenMatcher(extraOrigins = []) {
  const extra = extraOrigins.map((o) => originOf(parse(o))).filter(Boolean);
  const extraHosts = extraOrigins
    .map((o) => parse(o))
    .filter((u) => u?.host)
    .map(hostOf);
  const zones = rules.zones ?? [];
  const named = (host) =>
    rules.hosts.includes(host) || rules.domains.some((d) => under(host, d)) || zoned(zones, host);
  const zoneAncestor = (host) => zones.some((z) => under(z.domain, host));
  const covers = (host) =>
    [...rules.domains, ...rules.hosts].some((h) => under(h, host)) || zoneAncestor(host);

  const unwrap = (u) => {
    for (let i = 0; u && rules.innerSchemes.includes(scheme(u)) && i < 8; i += 1) {
      u = parse(u.href.slice(u.protocol.length));
    }
    return u;
  };

  const alias = (u) => {
    if (!u || scheme(u) !== 'about' || !rules.aboutScheme) return u;
    if (rules.inheriting.includes(`about:${u.pathname.toLowerCase()}`)) return u;
    return parse(`${rules.aboutScheme}://${u.pathname}${u.search}${u.hash}`) ?? u;
  };

  const exempt = (text) => text === '' || text === 'null' || text === '://';
  const failed = (u) => !u || rules.innerSchemes.includes(scheme(u));
  const unparseable = (text) => !exempt(text) && failed(unwrap(parse(text)));

  const url = (text, { readOnly = false } = {}) => {
    const u = alias(unwrap(parse(text)));
    if (failed(u)) return rules.unparseable === 'protected' && !readOnly && !exempt(text);
    const s = scheme(u);
    if (rules.anySchemes.includes(s)) return true;
    if ((rules.protectedSchemes ?? []).includes(s))
      return !(rules.schemeExceptions ?? []).includes(`${s}://${hostOf(u)}`);
    if (rules.schemes.includes(s) && named(hostOf(u))) return true;
    const o = originOf(u);
    return o !== null && extra.includes(o);
  };

  const inheriting = (text) => {
    if (text === '') return true;
    const u = parse(text);
    return (
      u !== null &&
      scheme(u) === 'about' &&
      rules.inheriting.includes(`about:${u.pathname.toLowerCase()}`)
    );
  };

  const lookalike = (origin) =>
    typeof origin === 'string' &&
    origin.toLowerCase().startsWith('about:') &&
    origin !== 'about://';

  const keptHosts = (rules.keptOrigins ?? [])
    .map((o) => parse(o))
    .filter((u) => u?.host && scheme(u) === 'https' && u.port === '')
    .map(hostOf);
  const keptOrigins = keptHosts.map((h) => `https://${h}`);

  const kept = (text) => {
    const u = parse(text);
    return u !== null && scheme(u) === 'https' && u.port === '' && keptHosts.includes(hostOf(u));
  };

  const keptTarget = ({ url: text, contextOrigin }) =>
    inheriting(text) ? keptOrigins.includes(contextOrigin) : kept(text);

  const target = ({
    url: text,
    previous = false,
    opener,
    type,
    documentURL,
    unreachableURL,
    navigating = false,
    contextOrigin,
  }) => {
    if (type && (rules.targetTypes ?? []).includes(type)) return true;
    if (
      rules.errorPage &&
      documentURL === rules.errorPage.url &&
      unreachableURL === text &&
      !navigating
    )
      return previous;
    if (inheriting(text))
      return previous || opener === 'protected' || opener === 'unknown' || lookalike(contextOrigin);
    return url(text);
  };

  const cookieDomain = (domain) => {
    let d = domain.toLowerCase();
    if (d.startsWith('.')) d = d.slice(1);
    if (d.endsWith('.')) d = d.slice(0, -1);
    if (d === '') return false;
    if (named(d) || covers(d)) return true;
    return extraHosts.some((h) => under(h, d));
  };

  const site = (text) => {
    const u = parse(text);
    return u !== null && rules.schemes.includes(scheme(u)) && zoneAncestor(hostOf(u));
  };

  const storageKey = (key) => {
    const [first, ...rest] = key.split('^');
    if (url(first, { readOnly: true })) return true;
    return rest
      .filter((p) => p.startsWith('0'))
      .map((p) => p.slice(1))
      .some((text) => url(text, { readOnly: true }) || site(text));
  };

  const extensionFrame = (text) => {
    const u = parse(text);
    if (!u || !(rules.extensionFrames?.schemes ?? []).includes(scheme(u))) return false;
    return !extra.includes(originOf(u));
  };

  return {
    url,
    target,
    kept,
    keptTarget,
    cookieDomain,
    storageKey,
    unparseable,
    extensionFrame,
    inheriting,
    zoneHost: (host) => zoned(zones, host.toLowerCase().replace(/\.$/, '')),
  };
}

export function frozenHeldListing(infos, isHeld) {
  const byId = new Map(infos.map((info) => [info.targetId, info]));
  const held = (id, seen) => {
    if (isHeld(id)) return true;
    if (!id || seen.has(id)) return false;
    seen.add(id);
    const info = byId.get(id);
    return held(info?.parentId, seen) || held(info?.openerId, seen);
  };
  return infos.filter((info) => !held(info.targetId, new Set())).map((info) => info.targetId);
}

export function frozenProtection(origins, signsIn) {
  const matcher = frozenMatcher(origins);
  const url = (value, options) =>
    typeof value === 'string' &&
    (matcher.url(value.replace(/^ws(s?):/i, 'http$1:'), options) || signsIn(value));
  const target = (facts) =>
    matcher.target(facts) || (!facts.type?.endsWith('worker') && signsIn(facts.url));
  const contextOrigin = (origin) => {
    if (origin === '://' || origin === 'about://') return false;
    return (typeof origin === 'string' && origin.toLowerCase().startsWith('about:')) || url(origin);
  };
  const frame = (facts) => {
    const failed = facts.unreachableURL ?? facts.unreachableUrl;
    return (
      url(facts.url) ||
      url(facts.securityOrigin) ||
      contextOrigin(facts.contextOrigin) ||
      (typeof facts.url === 'string' &&
        facts.url.startsWith('chrome-error:') &&
        (typeof failed !== 'string' || !URL.canParse(failed) || url(failed)))
    );
  };
  const siteDomain = (text) =>
    typeof text === 'string' && matcher.cookieDomain(URL.parse(text)?.hostname ?? '');
  const storageKey = (key) =>
    matcher.storageKey(key) ||
    key
      .split('^')
      .slice(1)
      .some((part) => part.startsWith('0') && siteDomain(part.slice(1)));
  const foreignWorld = (origin) =>
    /^(chrome-extension|moz-extension|safari-web-extension|ms-browser-extension):/i.test(origin);
  return { ...matcher, url, target, contextOrigin, frame, storageKey, foreignWorld };
}
