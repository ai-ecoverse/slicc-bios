import assert from 'node:assert/strict';
import { IDBObjectStore } from 'fake-indexeddb';
import { profile, read, release } from './installer-release-fixture.mjs';
import { reset } from './lend-fixture.mjs';

export const LIMIT = 12;
export const names = (count) => Array.from({ length: count }, (_, at) => `file-${at}.js`);
export const seed = (count, version) =>
  Object.fromEntries(names(count).map((name) => [name, `${name} of version ${version}\n`]));

export const sha256 = async (text) =>
  Buffer.from(await crypto.subtle.digest('SHA-256', Buffer.from(text))).toString('hex');

export async function empty(engine) {
  const { ledger } = await profile();
  reset(engine);
  return ledger;
}

export async function whole(ledger, files) {
  for (const [name, text] of Object.entries(files)) {
    assert.equal(await read(`os/${name}`), text);
    const { size, sha256: hash } = await ledger.lookup(`/os/${name}`);
    assert.deepEqual([size, hash], [text.length, await sha256(text)]);
  }
}

export function records(t) {
  const paths = [];
  const { put } = IDBObjectStore.prototype;
  t.mock.method(IDBObjectStore.prototype, 'put', function (value, ...rest) {
    if (value.source === 'os' && value.path) paths.push(value.path);
    return put.call(this, value, ...rest);
  });
  return paths;
}

function response(url, body, status = 200) {
  const made = new Response(body, { status });
  Object.defineProperties(made, { type: { value: 'cors' }, url: { value: url } });
  return made;
}

export function gated(t, files) {
  const args = release(files);
  const under = new Map();
  const asked = [];
  const stopped = [];
  const server = { args, under, asked, stopped, most: 0 };
  t.mock.method(globalThis, 'fetch', (input, { signal }) => {
    const url = String(input);
    const name = url.split('/').at(-1);
    const { promise, resolve, reject } = Promise.withResolvers();
    signal.throwIfAborted();
    asked.push(name);
    under.set(name, { url, resolve, reject });
    server.most = Math.max(server.most, under.size);
    signal.addEventListener('abort', () => {
      if (under.delete(name)) stopped.push(name);
      reject(signal.reason);
    });
    return promise;
  });
  server.answer = (name, body = files[name], status = 200) => {
    const { url, resolve } = under.get(name);
    under.delete(name);
    resolve(response(url, body, status));
  };
  server.end = () => {
    for (const { reject } of under.values()) reject(new Error('the browser closed'));
  };
  return server;
}
