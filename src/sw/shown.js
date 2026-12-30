import { isOs } from './loopback.js';
import { ranged } from './range.js';
import { PDF, plays, shownAs } from './shown-types.js';

export const GONE = 'SLICC isn’t showing this file. Open it from SLICC.\n';
export const ANSWER_MS = 29_000;

const SANDBOX =
  "sandbox allow-scripts allow-forms allow-popups allow-modals; frame-ancestors 'none'";
const DOCUMENT = "script-src 'none'; frame-ancestors 'none'";
const PLAYER =
  "default-src 'none'; media-src 'self'; style-src 'unsafe-inline'; frame-ancestors 'none'";

const DENIED = [
  'bluetooth',
  'camera',
  'clipboard-read',
  'display-capture',
  'geolocation',
  'hid',
  'local-fonts',
  'microphone',
  'midi',
  'serial',
  'usb',
  'window-management',
]
  .map((feature) => `${feature}=()`)
  .join(', ');

const UTF8 = ['text/html', 'text/plain'];

function policy(type) {
  if (type === PDF) return DOCUMENT;
  return plays(type) ? PLAYER : SANDBOX;
}

const headers = (type) => ({
  'cache-control': 'no-store',
  'content-security-policy': policy(type),
  'content-type': UTF8.includes(type) ? `${type}; charset=utf-8` : type,
  'cross-origin-resource-policy': 'same-origin',
  'permissions-policy': DENIED,
  'referrer-policy': 'no-referrer',
  'x-content-type-options': 'nosniff',
  'x-served-from': 'page',
});

function asked(client, path) {
  const { port1, port2 } = new MessageChannel();
  const { promise, resolve, reject } = Promise.withResolvers();
  port1.onmessage = ({ data }) => {
    port1.close();
    if (data?.blob instanceof Blob) resolve(data);
    else reject(new Error(`${client.url} doesn't show ${path}`));
  };
  client.postMessage({ shown: path }, [port2]);
  return promise;
}

async function kept(path, { clients, scope, wait }) {
  const windows = await clients.matchAll({ type: 'window', includeUncontrolled: true });
  const pages = windows.filter((client) => isOs(client, scope));
  const { promise: late, resolve } = Promise.withResolvers();
  const timer = setTimeout(resolve, wait, null);
  const found = Promise.any(pages.map((client) => asked(client, path))).catch(() => null);
  return Promise.race([found, late]).finally(() => clearTimeout(timer));
}

export async function shown(request, path, { clients, scope, wait = ANSWER_MS }) {
  const file = await kept(path, { clients, scope, wait });
  if (!file) return new Response(GONE, { status: 404, headers: headers('text/plain') });
  const type = shownAs(file.type) === file.type ? file.type : 'text/plain';
  if (!plays(type)) return new Response(file.blob, { headers: headers(type) });
  const part = ranged(request, file.blob);
  return new Response(part.body, {
    status: part.status,
    headers: { ...headers(type), ...part.headers },
  });
}
