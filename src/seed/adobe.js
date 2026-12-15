import { askBase, askHold, landed, markerUrl, UNHELD } from './held.js';
import { sevenHost } from './seven-host.js';
import { IMS_TOKEN } from './vault.js';

export const imsHosts = {
  prod: 'https://ims-na1.adobelogin.com',
  stg1: 'https://ims-na1-stg1.adobelogin.com',
};
export const IMS_ORIGINS = Object.values(imsHosts);
export const RELAY = 'https://www.sliccy.ai/auth/callback';
export const ADOBE_PROXY = 'https://presto.aem.new';
export const KEY_LABEL = 'SLICC';
export const CLIENTS_KEY = 'slicc-os.sign-in-clients';

export function storedClients(storage = globalThis.localStorage) {
  try {
    const list = JSON.parse(storage?.getItem(CLIENTS_KEY) ?? '[]');
    return Array.isArray(list) ? list.filter((id) => typeof id === 'string') : [];
  } catch {
    return [];
  }
}

export const SEVEN_CLIENT = 'experience-catalyst-prod';
export const PRESTO_CLIENT = 'experience-catalyst-presto';
export const SIGN_IN_CLIENTS = new Set([SEVEN_CLIENT, PRESTO_CLIENT, ...storedClients()]);

export function rememberClient(id) {
  if (!id || SIGN_IN_CLIENTS.has(id)) return;
  SIGN_IN_CLIENTS.add(id);
  try {
    globalThis.localStorage?.setItem(CLIENTS_KEY, JSON.stringify([...SIGN_IN_CLIENTS]));
  } catch {}
}
export const NEEDS_EXTENSION =
  'signing in to Adobe on this site needs slicc-extension: install slicc-extension, or open SLICC on its sliccy.ai address';

export function nonce(random = (bytes) => crypto.getRandomValues(bytes)) {
  const bytes = random(new Uint8Array(24));
  return btoa(String.fromCharCode(...bytes))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replaceAll('=', '');
}

function authorize({ clientId, scopes, imsEnvironment }, state) {
  rememberClient(clientId);
  const params = new URLSearchParams({
    client_id: clientId,
    scope: scopes,
    response_type: 'token',
    redirect_uri: RELAY,
    state: btoa(JSON.stringify(state)),
  });
  return `${imsHosts[imsEnvironment] ?? imsHosts.prod}/ims/authorize/v2?${params}`;
}

export function relayUrl(config, origin, value) {
  return authorize(config, { source: 'origin', origin, nonce: value });
}

export const OPENER_CHANNEL = 'slicc-oauth-relay';

export function openerUrl(config, value) {
  return authorize(config, { source: 'opener', nonce: value });
}

const SLICCY = /^https:\/\/[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.sliccy\.ai$/;
export const CHANNEL = 'slicc-sign-in';
export const FORCE_RELAY = 'slicc-os.sign-in';

export function relayed(origin) {
  return (
    SLICCY.test(origin ?? '') && origin !== 'https://www.sliccy.ai' && sevenHost(new URL(origin))
  );
}

export function tokenFrom(redirectUrl, expected) {
  return grantFrom(redirectUrl, expected).token;
}

export function grantFrom(redirectUrl, expected) {
  const url = new URL(redirectUrl);
  if (url.searchParams.get('nonce') !== expected)
    throw new Error('the sign-in answered for another request');
  const fragment = new URLSearchParams(url.hash.slice(1));
  const token = fragment.get('access_token');
  if (!token)
    throw new Error(
      fragment.get('error_description') ?? fragment.get('error') ?? 'Adobe sent no token'
    );
  const expiresIn = Number(fragment.get('expires_in'));
  return Number.isFinite(expiresIn) && expiresIn > 0 ? { token, expiresIn } : { token };
}

export function verifier(random = (bytes) => crypto.getRandomValues(bytes)) {
  return base64url(random(new Uint8Array(32)));
}

function base64url(bytes) {
  return btoa(String.fromCharCode(...bytes))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replaceAll('=', '');
}

export async function challengeOf(value) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return base64url(new Uint8Array(digest));
}

export function keyUrl({ proxy = ADOBE_PROXY, callback, challenge }) {
  const params = new URLSearchParams({
    callback_url: callback,
    code_challenge: challenge,
    code_challenge_method: 'S256',
    key_label: KEY_LABEL,
  });
  return `${proxy}/auth?${params}`;
}

export const KEY_CALLBACK = '/oauth/adobe-callback';
export const KEY_CHANNEL = 'slicc-adobe-key:';
export const KEY_ANSWER = 'adobe-key';
export const KEY_REFUSED = 'the sign-in was refused';
export const KEY_UNFINISHED = 'Adobe didn’t finish the sign-in. Try again.';
export const KEY_UNTAKEN = 'Adobe didn’t accept the sign-in. Try again.';
export const KEY_MISSING = 'Adobe gave no key. Try again.';
const CODE = /^[A-Za-z0-9_-]{1,512}$/;
const KEY = /^[\x21-\x7e]{1,512}$/;

export function keyHome(href = globalThis.location?.href) {
  return href ? new URL(`..${KEY_CALLBACK}`, href).href : undefined;
}

export function keyCallback(home, value) {
  return `${home}?${new URLSearchParams({ nonce: value })}`;
}

export function keyAnswer(data, at) {
  if (data?.type !== KEY_ANSWER || data.at !== at) return null;
  if (typeof data.code === 'string' && CODE.test(data.code)) return { code: data.code };
  if (data.error === 'access_denied') return { error: KEY_REFUSED };
  return typeof data.error === 'string' ? { error: KEY_UNFINISHED } : null;
}

export async function keyFor(code, value, { proxy = ADOBE_PROXY, fetcher, signal } = {}) {
  let response;
  try {
    response = await fetcher(`${proxy}/v1/auth/keys`, {
      method: 'POST',
      headers: { accept: 'application/json', 'content-type': 'application/json' },
      body: JSON.stringify({ code, code_verifier: value, code_challenge_method: 'S256' }),
      credentials: 'omit',
      redirect: 'error',
      ...(signal ? { signal } : {}),
    });
  } catch (error) {
    if (error?.name === 'AbortError') throw cancelled();
    throw new Error(KEY_MISSING);
  }
  if (response.status === 403) throw new Error(KEY_UNTAKEN);
  const body = response.ok ? await response.json().catch(() => null) : null;
  if (typeof body?.key !== 'string' || !KEY.test(body.key)) throw new Error(KEY_MISSING);
  const expiresAt = Date.parse(body.expires_at ?? '');
  return Number.isFinite(expiresAt) ? { token: body.key, expiresAt } : { token: body.key };
}

export function abortable(promise, signal) {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(cancelled());
  return new Promise((resolve, reject) => {
    const stop = () => reject(cancelled());
    signal.addEventListener('abort', stop, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', stop));
  });
}

export const SIGN_IN_TIMEOUT = 10 * 60 * 1000;

export const cancelled = () => new DOMException('the sign-in was cancelled', 'AbortError');

function waiting({ popup, signal, timeout, start, abandon = () => {} }) {
  return new Promise((resolve, reject) => {
    let done = false;
    let stop = () => {};
    const cancel = () => finish(cancelled());
    const finish = (error, token) => {
      if (done) return;
      done = true;
      clearTimeout(deadline);
      stop();
      signal?.removeEventListener('abort', cancel);
      if (!error) {
        resolve(token);
        return;
      }
      abandon();
      popup.close();
      reject(error);
    };
    const deadline = setTimeout(() => finish(new Error('the sign-in timed out')), timeout);
    signal?.addEventListener('abort', cancel);
    if (signal?.aborted) {
      cancel();
      return;
    }
    stop = start(
      (token) => finish(null, token),
      (error) => finish(error)
    );
  });
}

async function prepare(open, options, address, signal, hold, base) {
  if (signal?.aborted) throw cancelled();
  const marker = nonce();
  if ((await abortable(Promise.resolve(base(marker, signal)), signal)) === 'unheld')
    throw new Error(UNHELD);
  const popup = open(markerUrl(marker));
  if (!popup)
    throw new Error(
      "The browser blocked the sign-in window. Try signing in again when SLICC's main tab is ready."
    );
  try {
    const held = abortable(Promise.resolve(hold(marker, signal)), signal);
    held.catch(() => {});
    const config = await abortable(Promise.resolve(options()), signal);
    if ((await held) === 'unheld') throw new Error(UNHELD);
    if (!config) throw new Error('this account has no sign-in');
    popup.location.href = await abortable(Promise.resolve(address(config)), signal);
  } catch (error) {
    popup.close();
    landed(marker);
    throw error;
  }
  return { popup, marker };
}

function viaRelay({
  open,
  hold,
  base,
  origin,
  listen,
  timeout,
  address = (config, value) => relayUrl(config, origin, value),
  channel: name = CHANNEL,
}) {
  return async (_providerId, options, signal) => {
    const value = nonce();
    const { popup, marker } = await prepare(
      open,
      options,
      (config) => address(config, value),
      signal,
      hold,
      base
    );
    return waiting({
      popup,
      signal,
      timeout,
      start: (ok, fail) => {
        const channel = listen(name);
        channel.onmessage = ({ data }) => {
          if (data?.type !== 'oauth-callback' || data.nonce !== value) return;
          let token;
          try {
            token = grantFrom(data.redirectUrl, value);
          } catch (error) {
            fail(error);
            return;
          }
          ok(token);
        };
        return () => channel.close();
      },
    }).finally(() => landed(marker));
  };
}

function viaKey({ open, hold, base, home, listen, timeout, fetcher }) {
  return async (_providerId, options, signal) => {
    const value = nonce();
    const secret = verifier();
    const address = async () =>
      keyUrl({ callback: keyCallback(home, value), challenge: await challengeOf(secret) });
    const { popup, marker } = await prepare(open, options, address, signal, hold, base);
    const code = await waiting({
      popup,
      signal,
      timeout,
      start: (ok, fail) => {
        const channel = listen(`${KEY_CHANNEL}${value}`);
        channel.onmessage = ({ data }) => {
          const answer = keyAnswer(data, home);
          if (answer?.code) ok(answer.code);
          else if (answer) fail(new Error(answer.error));
        };
        return () => channel.close();
      },
    }).finally(() => landed(marker));
    return abortable(keyFor(code, secret, { fetcher, signal }), signal);
  };
}

const keys = new WeakMap();

function windows({
  open = (url) => window.open(url, 'slicc-sign-in', 'popup,width=520,height=720'),
  listen = (name) => new BroadcastChannel(name),
  holdWait,
  hosted = () => true,
  hold = (marker, signal) =>
    askHold(marker, { listen, signal, wait: holdWait, present: hosted, based: true }),
  base = (marker, signal) => askBase(marker, { listen, signal, wait: holdWait, present: hosted }),
}) {
  return { open, listen, hold, base };
}

export function keySignIn({
  timeout = SIGN_IN_TIMEOUT,
  home = keyHome(),
  fetcher = (input, init) => globalThis.fetch(input, init),
  ...rest
} = {}) {
  const key = viaKey({ ...windows(rest), home, timeout, fetcher });
  return (providerId, options, { signal } = {}) => key(providerId, options, signal);
}

export function signIn({
  open = (url) => window.open(url, 'slicc-sign-in', 'popup,width=520,height=720'),
  timeout = SIGN_IN_TIMEOUT,
  extension = globalThis.sliccExtension,
  origin = globalThis.location?.origin,
  force,
  shared = false,
  listen = (name) => new BroadcastChannel(name),
  holdWait,
  hosted = () => true,
  hold = (marker, signal) =>
    askHold(marker, { listen, signal, wait: holdWait, present: hosted, based: true }),
  base = (marker, signal) => askBase(marker, { listen, signal, wait: holdWait, present: hosted }),
}) {
  const relay = shared
    ? viaRelay({ open, hold, base, listen, timeout, address: openerUrl, channel: OPENER_CHANNEL })
    : viaRelay({ open, hold, base, origin, listen, timeout });
  const direct = extension?.signIn
    ? async (_providerId, options, signal) => {
        if (signal?.aborted) throw cancelled();
        const config = await abortable(Promise.resolve(options()), signal);
        if (!config) throw new Error('this account has no sign-in');
        rememberClient(config?.clientId);
        const token = await abortable(extension.signIn(config), signal);
        return typeof token === 'string' ? { token } : token;
      }
    : async () => {
        throw new Error(NEEDS_EXTENSION);
      };
  const forced = () => force ?? globalThis.localStorage?.getItem(FORCE_RELAY) === 'relay';
  const grant = (providerId, options, { signal } = {}) =>
    shared || relayed(origin) || forced()
      ? relay(providerId, options, signal)
      : direct(providerId, options, signal);
  const login = (providerId, options, context) =>
    grant(providerId, options, context).then((got) => got.token);
  login.grant = grant;
  keys.set(login, keySignIn({ open, listen, hold, base, timeout }));
  if (globalThis.sliccLoginDebug === true) globalThis.sliccLogin = login;
  return login;
}

export function sealedLogin(login, { vault, takes, key = keys.get(login) }) {
  return (providerId, options, context) => {
    if (providerId !== 'adobe' || !takes()) return login(providerId, options, context);
    return key(providerId, options, context).then(async ({ token, expiresAt }) => {
      await vault.seal({
        kind: 'model',
        provider: 'adobe',
        name: IMS_TOKEN,
        value: token,
        source: 'oauth:adobe',
        ...(expiresAt ? { expiresAt } : {}),
      });
      return { sealed: true };
    });
  };
}
