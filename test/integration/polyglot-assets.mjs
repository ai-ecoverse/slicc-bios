import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { copyFile, mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { argv, env } from 'node:process';
import { fileURLToPath } from 'node:url';
import { CURL as CURL_MACOS } from './darwin-assets.mjs';
import { ALPINE, CURL_LINUX, cacheRoot, linuxAssets } from './linux-assets.mjs';
import { CURL_WIN32, CURL_WIN64 } from './windows-assets.mjs';

export const DEMO = '/home/demo';
export const WIN64 = env.SLICC_POLYGLOT_WIN64 === '1';
export const SERVED = '/opt/polyglot/';
export const polyglotCache = join(cacheRoot, 'polyglot/');
const here = (name) => existsSync(fileURLToPath(new URL(name, import.meta.url)));

export const URL_ONE = 'http://registry.npmjs.org/unkernel';
export const FILTER_ONE = `"url = \\"${URL_ONE}/" + .["dist-tags"].latest + "\\""`;
export const FILTER_TWO = `"url = \\"" + (.dist.tarball | sub("^https:"; "http:")) + "\\""`;
export const WRITE_OUT = "'%{http_code} %{size_download} bytes\\n'";

export function pipeline([one, two, three]) {
  return [
    `./${one} -s ${URL_ONE}`,
    `jq -r '${FILTER_ONE}'`,
    `./${two} -s -K -`,
    `jq -r '${FILTER_TWO}'`,
    `./${three} -s -K - -o /dev/null -w ${WRITE_OUT}`,
  ];
}

export function timed(legs, file = '/tmp/polyglot-legs') {
  const lap = `lap() { local n=$1; shift; local a=$EPOCHREALTIME; "$@"; local s=$?; echo "$n $a $EPOCHREALTIME $s" >> ${file}; return $s; }`;
  return `${lap}; rm -f ${file}; ${legs.map((leg, i) => `lap ${i + 1} ${leg}`).join(' | ')}; cat ${file} >&2`;
}

export function laps(text) {
  const rows = text
    .trim()
    .split('\n')
    .map((line) => line.trim().split(/\s+/))
    .filter((cells) => cells.length === 4 && /^\d+$/.test(cells[0]))
    .map(([n, a, b, s]) => ({
      leg: Number(n),
      start: Number(a),
      end: Number(b),
      status: Number(s),
    }))
    .sort((x, y) => x.leg - y.leg);
  const zero = Math.min(...rows.map((row) => row.start));
  let before = zero;
  return rows.map((row) => {
    const own = row.end - Math.max(row.start, before);
    before = row.end;
    return {
      leg: row.leg,
      status: row.status,
      doneAt: Math.round((row.end - zero) * 1000),
      ownMs: Math.round(own * 1000),
    };
  });
}

export const SOURCES = {
  'curl-linux': {
    who: 'stunnel/static-curl 8.23.0-1, Linux aarch64 (musl, static)',
    url: CURL_LINUX.url,
    sha256: CURL_LINUX.sha256,
    member: CURL_LINUX.member,
  },
  'curl.exe': {
    who: 'curl.se 8.15.0_5, the official win32 build',
    url: CURL_WIN32.official,
    sha256: CURL_WIN32.sha256,
    member: CURL_WIN32.member,
  },
  'curl64.exe': {
    who: 'curl.se 8.23.0_10, the official win64 build',
    url: CURL_WIN64.url,
    sha256: CURL_WIN64.sha256,
    member: CURL_WIN64.member,
  },
  'curl-macos': {
    who: 'stunnel/static-curl 8.23.0-1, macOS arm64',
    url: CURL_MACOS.tarball,
    sha256: CURL_MACOS.tarballSha256,
    member: 'curl',
  },
};

export const BOXES = {
  'curl-linux': 'ELF     -> unkernel  (Linux 7.3 kernel compiled to wasm, aarch64 emulated)',
  'curl.exe': 'MZ / PE -> Boxedwine (Wine 11 on an emulated x86 Linux, compiled to wasm)',
  'curl64.exe': 'MZ / PE -> box64 + Wine 10 in unkernel (x86_64 on emulated aarch64)',
  'curl-macos': 'Mach-O  -> kido      (XNU / Darwin compiled to wasm, arm64 emulated)',
};

export function sources(files) {
  return files
    .map(({ name, sha256 }) => {
      const from = SOURCES[name];
      return [
        `${name}: ${from.who}`,
        `  archive  ${from.url}`,
        `  sha256   ${from.sha256}`,
        `  member   ${from.member}`,
        `  member sha256 ${sha256}`,
      ].join('\n');
    })
    .join('\n\n');
}

export function sums(files) {
  return files.map(({ name, sha256 }) => `${sha256}  ${name}`).join('\n');
}

export function demo(bins) {
  const names = [...new Set(bins)];
  const list = names.join(' ');
  const boxes = names.map((name) => `${name.padEnd(11)} ${BOXES[name]}`).join('\n');
  return `#!/bin/bash
cd ${DEMO}
say() { printf '\\n\\033[1;36m# %s\\033[0m\\n' "$*"; sleep "\${DEMO_PAUSE:-1}"; }
run() { printf '\\033[1;33m$\\033[0m \\033[1m%s\\033[0m\\n' "$*"; eval "$*"; }
say "Where does this shell run? Ask the kernel."
run 'uname -a'
say "It says Linux for POSIX's sake. Look closer: release, machine and OS."
run 'uname -r; uname -m; uname -o'
say "slicc-kernel: a wasm32 kernel (Emscripten) running in this browser tab. Not Windows, not Linux, not macOS."
if ! command -v xxd >/dev/null || ! command -v file >/dev/null; then
  say "Installing xxd and file: homescoop's wasm builds, from npm"
  run 'pnpm add -g @ai-ecoverse/wasm-xxd @ai-ecoverse/wasm-file >/dev/null 2>&1'
fi
say "Three curl binaries, one per operating system"
run 'ls -l ${list}'
run 'file ${list}'
say "Their first bytes are each OS's executable format"
${names.map((name) => `run 'xxd -l 16 ${name}'`).join('\n')}
say "Unmodified: each is byte for byte the file in its upstream release archive"
run 'cat SOURCES'
run 'sha256sum -c SHA256SUMS'
say "seven's kernel picks an emulator by those magic bytes (binfmt_misc style):"
printf '%s\\n' "${boxes}"
say "The pipeline: curl | jq | curl | jq | curl, each curl from a different OS"
run 'cat pipeline.sh'
run 'time bash pipeline.sh'
`;
}

export async function boxAssets() {
  const linux = await linuxAssets();
  const out = {
    linux: { file: 'curl-linux', path: linux.curl.path, ...linux.curl },
    distro: linux,
  };
  if (here('./windows-assets.mjs')) {
    const { windowsAssets } = await import('./windows-assets.mjs');
    out.windows = await windowsAssets();
  }
  if (here('./darwin-assets.mjs')) {
    const { darwinAssets } = await import('./darwin-assets.mjs');
    out.darwin = await darwinAssets();
  }
  return out;
}

export async function prepare() {
  const assets = await boxAssets();
  await mkdir(polyglotCache, { recursive: true });
  const files = [];
  const win64 = WIN64 ? assets.windows?.win64 : null;
  for (const box of ['linux', 'windows', 'win64', 'darwin']) {
    const asset = box === 'win64' ? win64 : assets[box];
    if (!asset) continue;
    await copyFile(asset.path, join(polyglotCache, asset.file));
    files.push({ name: asset.file, bytes: asset.bytes, sha256: asset.sha256, box });
  }
  const images = [
    {
      path: assets.distro.distro,
      url: assets.distro.distro,
      bytes: ALPINE.bytes,
      sha256: ALPINE.sha256,
    },
    ...(assets.windows?.images ?? []),
    ...(win64?.images ?? []),
    ...(assets.darwin?.images ?? []),
  ];
  const bins = [
    'curl-linux',
    win64?.file ?? assets.windows?.file ?? 'curl-linux',
    assets.darwin?.file ?? 'curl-linux',
  ];
  const script = Buffer.from(`cd ${DEMO}\n${pipeline(bins).join(' \\\n  | ')}\n`);
  const extra = [
    ['pipeline.sh', script],
    ['demo.sh', Buffer.from(demo(bins))],
    ['SOURCES', Buffer.from(`${sources(files)}\n`)],
    ['SHA256SUMS', Buffer.from(`${sums(files)}\n`)],
  ];
  const written = [];
  for (const [name, body] of extra) {
    await writeFile(join(polyglotCache, name), body);
    const sha256 = createHash('sha256').update(body).digest('hex');
    written.push({ name, bytes: body.byteLength, sha256 });
  }
  const manifest = { home: DEMO, images, files: [...files, ...written] };
  await writeFile(join(polyglotCache, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  return {
    assets,
    manifest,
    binaries: files.map((file) => file.name),
    roots: [
      [SERVED, polyglotCache],
      ...assets.distro.roots,
      ...(assets.windows?.roots ?? []),
      ...(assets.darwin?.roots ?? []),
    ],
  };
}

if (argv[1] === fileURLToPath(import.meta.url)) {
  const { binaries } = await prepare();
  console.log(`${polyglotCache}: ${binaries.join(', ')}, manifest.json, pipeline.sh, demo.sh`);
}
