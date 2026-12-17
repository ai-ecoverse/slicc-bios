import { execFile } from 'node:child_process';
import { readdir } from 'node:fs/promises';
import { relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { ROUTE } from '../../edge/publish.mjs';
import { OS_RELEASE, osRelease } from '../../edge/release.mjs';

export const src = fileURLToPath(new URL('../../src/', import.meta.url));

const onDisk = (await readdir(src, { recursive: true, withFileTypes: true }))
  .filter((entry) => entry.isFile())
  .map((entry) => relative(src, `${entry.parentPath}/${entry.name}`));

export const tree = [...onDisk, OS_RELEASE].sort();

export const RELEASE = osRelease({
  version: '1.2.3',
  date: new Date('2026-12-17T09:00:00Z'),
  build: 'c0ffee',
});

export function worker() {
  const bucket = { objects: new Set(['old/gone.js']), manifest: ['old/gone.js'] };
  let requests = 0;
  let cut = Number.POSITIVE_INFINITY;
  const fetcher = async (url, init = {}) => {
    requests += 1;
    if (requests > cut) throw new Error('the job was cancelled');
    const path = String(url).slice(`${ROUTE}/`.length);
    const method = init.method ?? 'GET';
    if (path === 'manifest' && method === 'GET') {
      return Response.json({ files: bucket.manifest });
    }
    if (path === 'manifest') {
      bucket.manifest = JSON.parse(init.body).files;
      return Response.json({ url: 'https://bb-x.sliccy.ai/' });
    }
    const file = decodeURIComponent(path.slice('files/'.length));
    if (method === 'DELETE') bucket.objects.delete(file);
    else bucket.objects.add(file);
    return Response.json({});
  };
  return {
    bucket,
    fetcher,
    cutAfter(n) {
      requests = 0;
      cut = n;
    },
  };
}

export const failures = {
  500: () => new Response(null, { status: 500 }),
  502: () => Response.json({ error: 'bad gateway' }, { status: 502 }),
  503: () => new Response('<html>overloaded</html>', { status: 503 }),
  429: () => Response.json({ error: 'slow down' }, { status: 429 }),
  network: () => {
    throw new TypeError('fetch failed');
  },
};

export const said = { 500: '500', 502: '502 bad gateway', 503: '503', 429: '429 slow down' };

export const pending = `PUT manifest ${JSON.stringify({ files: [...new Set(['old/gone.js', ...tree])].sort() })}`;

export const final = `PUT manifest ${JSON.stringify({ files: tree })}`;

export const branch = {
  ACTIONS_ID_TOKEN_REQUEST_URL: 'https://token.actions.example/',
  GITHUB_HEAD_REF: 'bb/x',
};

export const exec = promisify(execFile);

export const cli = fileURLToPath(new URL('../../edge/publish.mjs', import.meta.url));

export const pull = {
  GITHUB_HEAD_REF: 'bb/x',
  ACTIONS_ID_TOKEN_REQUEST_URL: 'https://token.actions.example/',
  ACTIONS_ID_TOKEN_REQUEST_TOKEN: 'request-secret-1',
};
