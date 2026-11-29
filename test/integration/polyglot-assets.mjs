import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { copyFile, mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { argv, env } from 'node:process';
import { fileURLToPath } from 'node:url';
import { ALPINE, cacheRoot, linuxAssets } from './linux-assets.mjs';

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
  await writeFile(join(polyglotCache, 'pipeline.sh'), script);
  const sha = createHash('sha256').update(script).digest('hex');
  const manifest = {
    home: DEMO,
    images,
    files: [...files, { name: 'pipeline.sh', bytes: script.byteLength, sha256: sha }],
  };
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
  console.log(`${polyglotCache}: ${binaries.join(', ')}, manifest.json, pipeline.sh`);
}
