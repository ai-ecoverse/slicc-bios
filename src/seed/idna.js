const BASE = 36;

function adapt(delta, count, first) {
  let d = first ? Math.floor(delta / 700) : delta >> 1;
  d += Math.floor(d / count);
  let k = 0;
  for (; d > 455; k += BASE) d = Math.floor(d / 35);
  return k + Math.floor((36 * d) / (d + 38));
}

function digit(code) {
  if (code >= 97 && code <= 122) return code - 97;
  if (code >= 48 && code <= 57) return code - 22;
  return BASE;
}

export function punycode(text) {
  const at = text.lastIndexOf('-');
  const out = at > 0 ? [...text.slice(0, at)] : [];
  if (out.some((ch) => ch.charCodeAt(0) >= 128)) return null;
  let [n, i, bias, p] = [128, 0, 72, at > 0 ? at + 1 : 0];
  while (p < text.length) {
    const old = i;
    for (let w = 1, k = BASE; ; k += BASE) {
      const d = p < text.length ? digit(text.charCodeAt(p++)) : BASE;
      if (d >= BASE) return null;
      i += d * w;
      const t = k <= bias ? 1 : k >= bias + 26 ? 26 : k - bias;
      if (d < t) break;
      w *= BASE - t;
    }
    bias = adapt(i - old, out.length + 1, old === 0);
    n += Math.floor(i / (out.length + 1));
    i %= out.length + 1;
    if (n > 0x10ffff) return null;
    out.splice(i++, 0, String.fromCodePoint(n));
  }
  return out.join('');
}

export function wellFormedHost(host) {
  return host.split('.').every((label) => {
    const lower = label.toLowerCase();
    if (!lower.startsWith('xn--')) return true;
    const decoded = punycode(lower.slice(4));
    return Boolean(decoded) && URL.parse(`http://${decoded}/`)?.hostname === lower;
  });
}
