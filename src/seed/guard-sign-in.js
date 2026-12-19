import { RELAY, SIGN_IN_CLIENTS } from './adobe.js';

const CALLBACK_NAMED = RELAY.replace(/^https?:\/\//, '').toLowerCase();
const CALLBACK_ORIGIN = new URL(RELAY).origin;
const CALLBACK_CUT = new RegExp(
  `(?:^|[^a-z0-9.-])${new URL(RELAY).host.toLowerCase().replaceAll('.', '\\.')}(?::443)?/?(?:[?&#;\\s]|$)`
);
const callbackOrigin = (uri) => {
  const parsed = URL.parse(uri);
  if (!parsed) return false;
  parsed.hostname = parsed.hostname.replace(/\.$/, '');
  return parsed.origin === CALLBACK_ORIGIN;
};
const byte = (_, hex) => String.fromCharCode(Number.parseInt(hex, 16));
const decoded = (run) => {
  try {
    return decodeURIComponent(run);
  } catch {
    return run.replace(/%([0-9a-f]{2})/gi, byte);
  }
};
export const decodeOnce = (text) =>
  text.replace(/\+/g, ' ').replace(/(?:%[0-9a-f]{2})+/gi, decoded);
const named = (lower, key, test) =>
  [...lower.matchAll(new RegExp(`[?&#]${key}=([^&#\\s]*)`, 'g'))].some(([, value]) => test(value));
const signInClient = (id) => [...SIGN_IN_CLIENTS].some((client) => client.toLowerCase() === id);

export function signsIn(url, { cut = false } = {}) {
  if (typeof url !== 'string' || !/^https?:/i.test(url)) return false;
  let text = url;
  for (let i = 0; i < 5; i += 1) {
    const lower = text.toLowerCase();
    if (lower.includes(CALLBACK_NAMED) || (cut && CALLBACK_CUT.test(lower))) return true;
    if (named(lower, 'redirect_uri', callbackOrigin) || named(lower, 'client_id', signInClient))
      return true;
    const next = decodeOnce(text);
    if (next === text) return false;
    text = next;
  }
  return true;
}
