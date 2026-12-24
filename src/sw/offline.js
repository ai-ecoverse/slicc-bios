import { sha256 } from './integrity.js';
import { satisfies } from './semver.js';

export const RESTORE = 'restore';
const LOCKED = '/var/lib/slicc/pnpm-lock.yaml';
const PAGE = '/os/index.html';
const KERNEL = '@ai-ecoverse/slicc-kernel';
const RESOLVED =
  /^ {2}'?((?:@[^/\s]+\/)?[^@'\s]+)@([^'(\s]+)'?:\n {4}resolution: \{integrity: ([^,}\s]+)/gm;
const SNAPSHOT =
  /^ {2}'?((?:@[^/\s]+\/)?[^@'\s]+)@([^'(\s:]+)[^\n]*(?:\n {4}[^\n]*)*?\n {4}optional: true$/gm;
const WAITING = /^# waiting for a newer kernel: (.+)$/m;

export function required(lock) {
  const optional = new Set(
    [...lock.matchAll(SNAPSHOT)].map(([, name, version]) => `${name}@${version}`)
  );
  const found = new Map();
  for (const [, name, version, integrity] of lock.matchAll(RESOLVED))
    if (!optional.has(`${name}@${version}`))
      found.set(name, [...(found.get(name) ?? []), { version, integrity }]);
  return found;
}

export async function usable({ ledger, read, exact = false }) {
  const lock = await (await read(LOCKED)).text();
  const packages = required(lock);
  const kernel = packages.get(KERNEL)?.[0].version;
  if (!kernel || (await ledger.status()).changed.length) return false;
  const waiting = new Set(WAITING.exec(lock)?.[1].split(' '));

  const accepted = async (path) => {
    const { engines } = JSON.parse(await (await read(`/${path}/package.json`)).text());
    return satisfies(kernel, engines?.['slicc-kernel'] ?? '*');
  };
  const installed = async ([name, pins]) => {
    const path = `node_modules/${name}`;
    const source = await ledger.source(path);
    if (!source) return false;
    const pinned = pins.some(({ integrity }) => integrity === source.integrity);
    if (!pinned && !(waiting.has(path) && (await accepted(path)))) return false;
    for (const { path: at, size } of await ledger.files(path))
      if ((await read(at)).size !== size) return false;
    return true;
  };
  const same = async (files) => {
    for (const { path, sha256: expected } of files)
      if ((await sha256(await (await read(path)).arrayBuffer())) !== expected) return false;
    return true;
  };
  const page = async () => {
    const files = await ledger.files('os');
    return files.some(({ path }) => path === PAGE) && (await same(files));
  };
  const everything = async () => !exact || same(await ledger.recorded());
  const checks = await Promise.all([page(), everything(), ...[...packages].map(installed)]);
  return checks.every(Boolean);
}

export const NEEDS_CONNECTION = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <meta name="color-scheme" content="light dark">
    <title>SLICC needs a connection</title>
    <style>
      body { box-sizing: border-box; min-height: 100dvh; margin: 0; padding: 24px; display: grid; place-content: center; font: 16px/1.5 system-ui, sans-serif; background: light-dark(#f8f8f8, #1b1b1b); color: light-dark(#222, #eee); }
      main { max-width: 32rem; }
      h1 { margin: 0 0 8px; font-size: 24px; line-height: 1.25; }
      p { margin: 0 0 16px; }
      button { padding: 8px 16px; border: 0; border-radius: 16px; font: inherit; font-weight: 700; background: light-dark(#222, #eee); color: light-dark(#fff, #111); cursor: pointer; }
    </style>
  </head>
  <body>
    <main data-offline>
      <h1>SLICC needs a connection</h1>
      <p>You’re offline, and SLICC can’t start from this browser alone: it isn’t completely installed here, or some of its files need repair. Connect to the internet, then try again.</p>
      <button type="button" onclick="location.reload()">Try again</button>
    </main>
  </body>
</html>
`;
