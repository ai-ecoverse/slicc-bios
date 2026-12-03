import { CHANNEL, KEY_ANSWER, KEY_CALLBACK, KEY_CHANNEL } from './adobe.js';
import { notSeven, refusesBoot } from './seven-host.js';

const GRANT = ['access_token', 'expires_in', 'error', 'error_description'];

export function needed(href) {
  const url = new URL(href);
  const nonce = url.searchParams.get('nonce');
  const fragment = new URLSearchParams(url.hash.slice(1));
  const kept = new URLSearchParams();
  for (const name of GRANT) if (fragment.has(name)) kept.set(name, fragment.get(name));
  const query = nonce === null ? '' : `?${new URLSearchParams({ nonce })}`;
  return { nonce, redirectUrl: `${url.origin}${url.pathname}${query}#${kept}` };
}

export function keyed(href) {
  const url = new URL(href);
  const nonce = url.searchParams.get('nonce');
  const message = { type: KEY_ANSWER, at: `${url.origin}${url.pathname}` };
  for (const name of ['code', 'error'])
    if (url.searchParams.has(name)) message[name] = url.searchParams.get(name);
  return { nonce, message };
}

function send(listen, name, message) {
  const channel = listen(name);
  channel.postMessage(message);
  channel.close();
}

export function relay({ location, history, document, close, listen, taken = null }) {
  if (refusesBoot(location)) return notSeven(document, location.origin);
  const url = new URL(taken ?? location.href);
  if (url.pathname.endsWith(KEY_CALLBACK)) {
    const { nonce, message } = keyed(url.href);
    if (nonce) send(listen, `${KEY_CHANNEL}${nonce}`, message);
  } else {
    const { nonce, redirectUrl } = needed(url.href);
    send(listen, CHANNEL, { type: 'oauth-callback', nonce, redirectUrl });
  }
  history.replaceState(null, '', url.pathname);
  document.getElementById('msg').textContent = 'Signed in. You can close this window.';
  setTimeout(close, 300);
}

export function page() {
  const taken = typeof globalThis.sliccCallback === 'string' ? globalThis.sliccCallback : null;
  delete globalThis.sliccCallback;
  return {
    location,
    history,
    document,
    close: () => window.close(),
    listen: (name) => new BroadcastChannel(name),
    taken,
  };
}

if (globalThis.document?.getElementById('msg')) relay(page());
