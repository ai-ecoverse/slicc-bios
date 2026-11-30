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

const WAYBACK = 'https://web.archive.org/web/20260104161912id_/';
const CURL_SE_INDEX = 'https://web.archive.org/web/20250827065116id_/https://curl.se/windows/';
const LINUX_TGZ = 'curl-linux-aarch64-musl-8.23.0-1.tar.xz';
const MACOS_TGZ = 'curl-macos-arm64-8.23.0-1.tar.xz';
const WIN_ZIP = 'curl-8.15.0_5-win32-mingw.zip';
const STATIC = 'https://github.com/stunnel/static-curl/releases/download/8.23.0-1';
const STAGE = '/home/show';

function q(text) {
  return `'${text.replaceAll("'", "'\\''")}'`;
}

export function showPipeline() {
  const tag = (os) => `'%{stderr}  [${os} curl] %{http_code}, %{size_download} bytes\\n'`;
  return [
    `./curl-linux -sS -w ${tag('Linux  ')} ${URL_ONE}`,
    `jq -r '${FILTER_ONE}' | tee /dev/stderr`,
    `./curl.exe -sS -K - -w ${tag('Windows')}`,
    `jq -r '${FILTER_TWO}' | tee /dev/stderr`,
    `./curl-macos -sS -K - -o /dev/null -w '%{stderr}  [macOS   curl] %{http_code}, %{size_download} bytes\\n%{stdout}%{http_code} %{size_download} bytes\\n'`,
  ].join(' \\\n  | ');
}

export function demo() {
  const pipe = showPipeline();
  const lines = [
    '#!/bin/bash',
    'P=${DEMO_PAUSE:-2}',
    'act() { printf \'\\n\\033[1;35m== %s ==\\033[0m\\n\' "$*"; sleep "$P"; }',
    'say() { printf \'\\033[36m# %s\\033[0m\\n\' "$*"; sleep "$P"; }',
    'run() { printf \'\\033[1;33m$\\033[0m \\033[1m%s\\033[0m\\n\' "$*"; eval "$*"; sleep 1; }',
    'clear',
    'act "1. The ordinary world"',
    'say "A shell. Nothing special about it."',
    "run 'uname -a'",
    "run 'whoami'",
    "run 'uptime'",
    `run ${q(`curl -s https://registry.npmjs.org/unkernel | jq -r '.name + " " + .["dist-tags"].latest + ": " + .description'`)}`,
    'act "2. The props"',
    'say "Three curls, from three operating systems, straight from their publishers"',
    `run ${q(`rm -rf ${STAGE} && mkdir -p ${STAGE} && cd ${STAGE}`)}`,
    `run ${q(`curl -sSLO -w '%{filename_effective}: %{size_download} bytes\\n' ${STATIC}/${LINUX_TGZ}`)}`,
    `run ${q(`curl -sSLO -w '%{filename_effective}: %{size_download} bytes\\n' ${STATIC}/${MACOS_TGZ}`)}`,
    'say "curl.se no longer serves its win32 build, so this one comes from the Internet Archive"',
    `run ${q(`curl -sSL -o ${WIN_ZIP} -w '%{filename_effective}: %{size_download} bytes\\n' ${WAYBACK}https://curl.se/windows/dl-8.15.0_5/${WIN_ZIP}`)}`,
    `run ${q(`tar -xof ${LINUX_TGZ} curl && mv curl curl-linux`)}`,
    `run ${q(`tar -xof ${MACOS_TGZ} curl && mv curl curl-macos`)}`,
    `run ${q(`unzip -jq ${WIN_ZIP} curl-8.15.0_5-win32-mingw/bin/curl.exe`)}`,
    `run ${q('chmod +x curl-linux curl.exe curl-macos && ls -l curl-linux curl.exe curl-macos')}`,
    'act "3. Inspect the props"',
    "run 'file curl-linux curl.exe curl-macos'",
    "run 'xxd -l 16 curl-linux'",
    "run 'xxd -l 16 curl.exe'",
    "run 'xxd -l 16 curl-macos'",
    'say "Unmodified? Hash the downloads, and ask each publisher what they should be"',
    `run ${q(`sha256sum ${LINUX_TGZ} ${MACOS_TGZ} ${WIN_ZIP}`)}`,
    `run ${q(`curl -s https://github.com/stunnel/static-curl/releases/expanded_assets/8.23.0-1 | grep -oE 'sha256:[0-9a-f]{64}" aria-label="Copy to clipboard digest for curl-(linux-aarch64-musl|macos-arm64)-8[^"]*' | sed 's/" aria-label="Copy to clipboard digest for /  /'`)}`,
    `run ${q(`curl -s ${CURL_SE_INDEX} | grep -o '${WIN_ZIP}.txt">sha256</a>: [0-9a-f]*'`)}`,
    `run ${q(`rm ${LINUX_TGZ} ${MACOS_TGZ} ${WIN_ZIP}`)}`,
    'act "4. The trick"',
    'say "curl | jq | curl | jq | curl, with a different curl in each place"',
    `run ${q(pipe)}`,
    'act "5. Wait, what?"',
    'say "What exactly did we just run?"',
    "run './curl-linux --version | head -1'",
    "run './curl.exe --version | head -1'",
    "run './curl-macos --version | head -1'",
    'say "A Linux curl, a Windows curl and a macOS curl, on a machine that is none of the three:"',
    "run 'uname -srmo'",
    'act "6. Once more, with time"',
    'say "The one trick we allow ourselves: the emulators are warm now"',
    `run ${q(`time ( ${pipe} )`)}`,
    'act "7. The reveal"',
    'say "seven reads the first bytes of every program it starts, and picks a runtime:"',
    "printf '  %-8s %s\\n' 'ELF' 'unkernel: a real Linux kernel compiled to WebAssembly, aarch64 emulated' 'PE (MZ)' 'Boxedwine: Wine on an emulated x86 Linux, compiled to WebAssembly' 'Mach-O' 'kido: the XNU kernel compiled to WebAssembly, arm64 emulated'",
    'sleep "$P"',
    'say "Each runtime reaches the network through seven, and seven\'s bash pipes them together"',
    'say "So where is all of this running?"',
    'sleep 4',
  ];
  return `${lines.join('\n')}\n`;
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
    ['demo.sh', Buffer.from(demo())],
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
