const COOKIE_HEADER = /^(?:set-)?cookie2?$/i;
const COOKIE_LINE = /^(?:set-)?cookie2?\s*:/i;
const COOKIE_DOMAIN = /(?:^|;)\s*domain\s*=\s*"?([^;"]*)/gi;
const LINES = /\r\n|[\r\n\0]/;

const decoded = (text) => {
  try {
    return atob(text);
  } catch {
    return '';
  }
};

export function setsProtectedCookie(is, { responseHeaders, binaryResponseHeaders }) {
  const lines = [];
  for (const entry of Array.isArray(responseHeaders) ? responseHeaders : [])
    if (COOKIE_HEADER.test(entry?.name ?? ''))
      lines.push(...String(entry.value ?? '').split(LINES));
  if (typeof binaryResponseHeaders === 'string')
    for (const line of decoded(binaryResponseHeaders).split(LINES))
      if (COOKIE_LINE.test(line)) lines.push(line.slice(line.indexOf(':') + 1));
  return lines.some((line) => setsProtected(is, line));
}

export function cookieless(params, is, safe) {
  const clean = { ...params };
  const hidden = new Set();
  for (const key of ['associatedCookies', 'blockedCookies', 'exemptedCookies'])
    if (Array.isArray(clean[key]))
      clean[key] = clean[key].filter(({ cookie, cookieLine } = {}) => {
        const line = !cookie && (typeof cookieLine !== 'string' || setsProtected(is, cookieLine));
        if (line || is.cookieDomain(cookie?.domain ?? '')) return !hidden.add(cookie?.name);
        return true;
      });
    else delete clean[key];
  const named = safe || Array.isArray(params.associatedCookies);
  const scrub = (name, value) => {
    if (!COOKIE_HEADER.test(name)) return value;
    const sent = /^cookie2?$/i.test(name);
    const parts = `${value}`.trim().split(sent ? /;\s*/ : LINES);
    const kept = sent
      ? named && parts.filter((pair) => !hidden.has(pair.split('=')[0].trim())).join('; ')
      : parts.filter((line) => !setsProtected(is, line)).join('\n');
    return kept || undefined;
  };
  const entries = Object.entries(Object(clean.headers)).map(([n, v]) => [n, scrub(n, v)]);
  if (clean.headers) clean.headers = Object.fromEntries(entries.filter(([, v]) => v !== undefined));
  const line = (l) => (safe ? !setsProtected(is, l) : !COOKIE_LINE.test(l));
  if (typeof params.headersText === 'string')
    clean.headersText = params.headersText.split('\n').filter(line).join('\n');
  if (!safe) delete clean.cookiePartitionKey;
  return clean;
}

const setsProtected = (is, line) =>
  [...line.matchAll(COOKIE_DOMAIN)].some(([, domain]) => is.cookieDomain(domain.trim()));

export function badCookieURLs(is, urls) {
  return [urls ?? []].flat().some((url) => {
    const host = URL.parse(url)?.hostname;
    if (!host || is.unparseable(url)) return true;
    return is.zoneHost(host) && is.unparseable(`https://idna-check.${host}/`);
  });
}

export function unsafeCookie(is, cookie) {
  if (!cookie || typeof cookie !== 'object') return true;
  if (cookie.url !== undefined && is.url(cookie.url)) return true;
  if (cookie.domain !== undefined && is.cookieDomain(cookie.domain)) return true;
  return cookie.url === undefined && cookie.domain === undefined;
}
