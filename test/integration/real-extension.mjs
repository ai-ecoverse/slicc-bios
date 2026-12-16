import { execFile, spawn } from 'node:child_process';
import { createHash, X509Certificate } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { request } from 'node:http';
import { createServer } from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import signInRelease from '../../.github/slicc-extension-sign-in.json' with { type: 'json' };
import { launch } from './chrome.mjs';
import { fetchExtension } from './extension-download.mjs';

export { fetchExtension } from './extension-download.mjs';

const run = promisify(execFile);

const tagged = (tag, sha256) => ({
  version: tag.slice(1),
  url: `https://github.com/ai-ecoverse/slicc-extension/releases/download/${tag}/slicc-extension.zip`,
  sha256,
});
const release = (version, sha256) => tagged(`v${version}`, sha256);
export const SIGN_IN_BASELINE = release(
  '7.17.1',
  'c191206c6aa8c1e95010d1488aa7ee1bee06b132083791e8a44014bd14867519'
);
export const SIGN_IN_RELEASE = tagged(signInRelease.tag, signInRelease.sha256);
export const CURRENT_EXTENSION = release(
  '7.15.8',
  '79e1c7bbf6ea0d4689a8c5326cfb29f1841852a2819fa4be05381c50f15d1e78'
);
export const FRAME_EXTENSION = release(
  '7.14.2',
  '74a71afd8982c32407074ecf8e4b5a1685600d6490e0b63bc89ca4cfa7e8e20b'
);
export const UNSUPPORTED_EXTENSION = release(
  '7.9.16',
  '65efcc22918b32adda99bc4ff85e5856bead6530f43a3c6a558a2ddd8227bb2b'
);
export const FRAMEBUSTER_EXTENSION = release(
  '7.19.1',
  '6aa67f95f354eb03187ebdf8894fa6dc8d505c4926340e1b67171d63386839aa'
);
export const OLDER_FRAMEBUSTER_EXTENSION = release(
  '7.18.0',
  'f030c55b8507079bd498476cbbdd84949621abe4af14c66f951c9d7b3feb459b'
);
export const EXTENSIONS = [CURRENT_EXTENSION];
export const EXTENSION = CURRENT_EXTENSION;
export const SEVEN = 'https://seven.sliccy.ai/';

export function stableExtension(version, sha256) {
  if (!/^\d+\.\d+\.\d+$/.test(version) || !/^[0-9a-f]{64}$/.test(sha256))
    throw new Error('expected an exact stable extension version and ZIP digest');
  return release(version, sha256);
}

const verified = new Map();

export async function unpacked(extension, dir) {
  const root = join(dir, 'unpacked');
  const zip = verified.get(extension.sha256) ?? (await fetchExtension(extension));
  verified.set(extension.sha256, zip);
  await mkdir(root, { recursive: true });
  await writeFile(join(dir, 'slicc-extension.zip'), zip);
  await run('unzip', ['-q', join(dir, 'slicc-extension.zip'), '-d', root]);
  return root;
}

export async function certificate(hostname = 'seven.sliccy.ai') {
  const dir = await mkdtemp(join(tmpdir(), 'seven-front-'));
  const key = join(dir, 'key.pem');
  const cert = join(dir, 'cert.pem');
  await run('openssl', [
    'req',
    '-x509',
    '-newkey',
    'rsa:2048',
    '-nodes',
    '-days',
    '2',
    '-subj',
    `/CN=${hostname}`,
    ...(hostname === 'seven.sliccy.ai' ? [] : ['-addext', `subjectAltName=DNS:${hostname}`]),
    '-keyout',
    key,
    '-out',
    cert,
  ]);
  const pair = { key: await readFile(key), cert: await readFile(cert) };
  await rm(dir, { recursive: true, force: true });
  return pair;
}

export async function front(upstream, { onlyHost, record = true } = {}) {
  const requests = [];
  const pair = await certificate(onlyHost);
  const spki = createHash('sha256')
    .update(new X509Certificate(pair.cert).publicKey.export({ type: 'spki', format: 'der' }))
    .digest('base64');
  const server = createServer(pair, (req, res) => {
    const host = (req.headers.host ?? '').split(':')[0];
    if (onlyHost && onlyHost !== host) return res.writeHead(404).end();
    if (record)
      requests.push(
        `https://${host}${new URL(req.url ?? '/', 'https://seven.sliccy.ai').pathname}`
      );
    const up = request(
      {
        host: upstream.url.hostname,
        port: upstream.url.port,
        path: req.url,
        method: req.method,
        headers: { ...req.headers, host: upstream.url.host },
      },
      (answer) => {
        res.writeHead(answer.statusCode, answer.headers);
        answer.pipe(res);
      }
    );
    up.on('error', () => res.writeHead(502).end());
    req.pipe(up);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    port: server.address().port,
    spki,
    requests,
    close: () => {
      server.closeAllConnections();
      server.close();
    },
  };
}

export async function display() {
  if (process.platform !== 'linux' || process.env.DISPLAY) return () => {};
  for (let n = 90; n < 120; n += 1) {
    if (existsSync(`/tmp/.X11-unix/X${n}`) || existsSync(`/tmp/.X${n}-lock`)) continue;
    const child = spawn('Xvfb', [`:${n}`, '-screen', '0', '1280x800x24', '-nolisten', 'tcp'], {
      stdio: 'ignore',
    });
    let failed = null;
    child.once('error', (error) => {
      failed = error;
    });
    child.once('exit', (code) => {
      failed ??= new Error(`Xvfb :${n} exited with ${code}`);
    });
    const deadline = Date.now() + 15000;
    while (!existsSync(`/tmp/.X11-unix/X${n}`)) {
      if (failed) throw new Error(`headed Chrome needs Xvfb on Linux: ${failed.message}`);
      if (Date.now() > deadline) {
        child.kill();
        throw new Error(`Xvfb :${n} made no socket within 15 s`);
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    process.env.DISPLAY = `:${n}`;
    return () => {
      delete process.env.DISPLAY;
      child.kill();
    };
  }
  throw new Error('no free X display between :90 and :119');
}

export async function realExtension({
  rules = [],
  args = [],
  extension = EXTENSION,
  extensions = [],
  realistic = false,
  tools = true,
} = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'seven-extension-'));
  let undisplay;
  const upstream = { url: null };
  let tls;
  let chrome;
  try {
    const root = await unpacked(extension, dir);
    undisplay = realistic ? await display() : () => {};
    tls = await front(upstream);
    chrome = await launch({
      realistic,
      tools,
      extensions: [root, ...extensions],
      args: [
        ...args,
        '--ignore-certificate-errors',
        `--host-resolver-rules=${[`MAP seven.sliccy.ai 127.0.0.1:${tls.port}`, ...rules].join(', ')}`,
      ],
    });
  } catch (error) {
    tls?.close();
    undisplay?.();
    await rm(dir, { recursive: true, force: true });
    throw error;
  }
  upstream.url = new URL(chrome.url);
  const close = chrome.close;
  const page = chrome.page;
  chrome.front = tls.requests;
  chrome.close = async (...rest) => {
    tls.close();
    try {
      return await close.apply(chrome, rest);
    } finally {
      undisplay();
      await rm(dir, { recursive: true, force: true });
    }
  };
  chrome.page = async (t) => {
    tls.requests.length = 0;
    return page(t);
  };
  return chrome;
}
