import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readdir } from 'node:fs/promises';
import { relative } from 'node:path';
import { env } from 'node:process';
import { fileURLToPath } from 'node:url';
import { AwsClient } from 'aws4fetch';
import { API, S3 } from '../../edge/publish.mjs';
import { OS_RELEASE } from '../../edge/release.mjs';

export const VERSION = '1.2.3';
env.RELEASE_VERSION = VERSION;

const src = fileURLToPath(new URL('../../src/', import.meta.url));
const onDisk = (await readdir(src, { recursive: true, withFileTypes: true }))
  .filter((entry) => entry.isFile())
  .map((entry) => relative(src, `${entry.parentPath}/${entry.name}`));
export const tree = [...onDisk, OS_RELEASE].sort();

export const TOKEN = 'dummy-deploy-token-value';
export const ID = 'dummy-token-id';
export const SECRET = createHash('sha256').update(TOKEN).digest('hex');

export function cloudflare({
  manifest = { branch: 'main', files: ['old/gone.js', tree[0]] },
  verify = 'active',
  answer,
  busy = [],
} = {}) {
  const bucket = new Map([['seven/old/gone.js', 'old']]);
  if (manifest) bucket.set('seven.json', JSON.stringify(manifest));
  const requests = [];
  const resign = new AwsClient({
    accessKeyId: ID,
    secretAccessKey: SECRET,
    service: 's3',
    region: 'auto',
  });
  const fetcher = async (input, init = {}) => {
    const request = new Request(input, init);
    const body = request.method === 'PUT' ? Buffer.from(await request.arrayBuffer()) : undefined;
    requests.push({
      url: request.url,
      method: request.method,
      headers: Object.fromEntries(request.headers),
      body,
    });
    if (request.url === API) {
      if (request.headers.get('authorization') !== `Bearer ${TOKEN}`)
        return Response.json({ success: false }, { status: 401 });
      return Response.json({ success: true, result: { id: ID, status: verify } });
    }
    assert.ok(request.url.startsWith(`${S3}/`), request.url);
    const datetime = request.headers.get('x-amz-date');
    const expected = await resign.sign(request.url, {
      method: request.method,
      body,
      aws: { datetime },
    });
    assert.equal(
      request.headers.get('authorization'),
      expected.headers.get('authorization'),
      `${request.method} ${request.url} is signed with the token's id and sha256`
    );
    const key = decodeURIComponent(request.url.slice(S3.length + 1));
    if (request.method === 'GET' && key === 'seven.json' && busy.length > 0) {
      return new Response('<html>busy</html>', busy.shift());
    }
    const answered = answer?.(request.method, key);
    if (answered) return answered;
    if (request.method === 'GET')
      return bucket.has(key) ? new Response(bucket.get(key)) : new Response('', { status: 404 });
    if (request.method === 'DELETE') {
      bucket.delete(key);
      return new Response(null, { status: 204 });
    }
    bucket.set(key, body.toString('latin1'));
    return new Response('', { status: 200 });
  };
  const sleep = async (ms) => {
    requests.push({ method: 'SLEEP', url: ms });
  };
  return { bucket, requests, fetcher, sleep };
}

export const log = (r2) => r2.requests.map(({ method, url }) => `${method} ${url}`);

export const key = (path) => `${S3}/${path.split('/').map(encodeURIComponent).join('/')}`;
