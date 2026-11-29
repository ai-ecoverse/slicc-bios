import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFile, mkdir, mkdtemp, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { argv, env } from 'node:process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { cacheRoot, download } from './linux-assets.mjs';

const run = promisify(execFile);

export const windowsCache = join(cacheRoot, 'windows/');
export const SERVED = '/opt/windows/';

export const CURL_WIN32 = {
  url: 'https://web.archive.org/web/20260104161912id_/https://curl.se/windows/dl-8.15.0_5/curl-8.15.0_5-win32-mingw.zip',
  official: 'https://curl.se/windows/dl-8.15.0_5/curl-8.15.0_5-win32-mingw.zip',
  bytes: 8131851,
  sha256: '54980467bfc32b8bca5c01a34fd1b383caa90918968c7d292c5f5c905ed02aa5',
  member: 'curl-8.15.0_5-win32-mingw/bin/curl.exe',
  path: 'windows/curl-8.15.0_5-win32-mingw.zip',
};

export const CURL_WIN64 = {
  url: 'https://curl.se/windows/dl-8.23.0_10/curl-8.23.0_10-win64-mingw.zip',
  sha256: '7157104332c15c80edba0359446584cb317c63f4c3cf5e569b76ecad5aa0e197',
  member: 'curl-8.23.0_10-win64-mingw/bin/curl.exe',
  path: 'windows/curl-8.23.0_10-win64-mingw.zip',
};

export const WINE_FS = {
  url: 'https://boxedwine.org/v2/48/TinyCore15Wine11.0-web.zip',
  bytes: 96629131,
  sha256: 'be55b078d6937d4ad5d0fb45d152307121b193a6e51c43d7cab3ae26e001d64e',
  path: 'windows/v48/TinyCore15Wine11.0-web.zip',
  opfs: '/opt/windows/v48/TinyCore15Wine11.0-web.zip',
};

export const DEBIAN = {
  url: 'https://github.com/pithings/unkernel/releases/download/v0.2.0-261127-3b71fa5/debian.erofs',
  bytes: 77819904,
  sha256: '18e863fd85a63b26f1b017ad76f560f169e8dde74619f0378f72bfaae22db30d',
  path: 'unkernel/v0.2.0-261127-3b71fa5/debian.erofs',
  opfs: '/opt/unkernel/v0.2.0-261127-3b71fa5/debian.erofs',
};

const POOL = 'https://deb.debian.org/debian/pool/main';
export const WIN64_DEBS = [
  [
    `${POOL}/b/box64/box64_0.3.4%2bdfsg-1_arm64.deb`,
    3082432,
    '1ab649e3642e8bb1e3041b3fd29627f303ffc9375d71bfd5c05444c103ece1f1',
  ],
  [
    `${POOL}/c/cross-toolchain-base/libc6-amd64-cross_2.41-11cross1_all.deb`,
    1560032,
    'b0e7cce4eb4029b5f23a67c439f0e13b5b8418be949390fd22ebc67e30a659aa',
  ],
  [
    `${POOL}/g/gcc-14-cross/gcc-14-cross-base_14.2.0-19cross1_all.deb`,
    44884,
    'a6c277ad0961c1e69bebd2509151733961ea49bb53ff64aa1dac72b5929babf0',
  ],
  [
    `${POOL}/g/gcc-14-cross/libgcc-s1-amd64-cross_14.2.0-19cross1_all.deb`,
    72772,
    'b319ad73d3233bfe2ac72896a7a921208035c39ea27795377c9522c728846e53',
  ],
  [
    `${POOL}/g/gcc-14-cross/libstdc%2b%2b6-amd64-cross_14.2.0-19cross1_all.deb`,
    665452,
    '3f129c30e478ef19694e6b3c796e90796316cc698395de98ecd52b1f91494912',
  ],
].map(([url, bytes, sha256]) => {
  const name = decodeURIComponent(url.split('/').at(-1));
  return { url, bytes, sha256, path: `windows/win64/${name}`, opfs: `/opt/windows/win64/${name}` };
});

export const WINE64 = {
  url: 'https://github.com/Kron4ek/Wine-Builds/releases/download/10.0/wine-10.0-amd64-wow64.tar.xz',
  bytes: 65074156,
  sha256: 'aeebbbf239e548f0136f1cd72a2e109dd9a572a8f703da3c09fa40d74d5c255f',
  path: 'windows/win64/wine-10.0-amd64-wow64.tar.xz',
  opfs: '/opt/windows/win64/wine-10.0-amd64-wow64.tar.xz',
};

export const BOXEDWINE = {
  repo: 'https://github.com/danoon2/Boxedwine.git',
  commit: '0fa70a84992fb5bf638f05eaf889e0b465282d90',
  patch: fileURLToPath(new URL('./fixtures/boxedwine/headless.patch', import.meta.url)),
  files: ['boxedwine.js', 'boxedwine.wasm'],
};

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const exists = (path) =>
  stat(path).then(
    (info) => info.isFile(),
    () => false
  );

async function member(asset, out) {
  if (await exists(out)) return readFile(out);
  const zip = join(cacheRoot, asset.path);
  await download(asset, zip);
  const { stdout } = await run('unzip', ['-p', zip, asset.member], {
    encoding: 'buffer',
    maxBuffer: 64 * 1024 * 1024,
  });
  await mkdir(windowsCache, { recursive: true });
  await writeFile(`${out}.part`, stdout);
  await rename(`${out}.part`, out);
  return stdout;
}

function emsdkEnv() {
  const roots = [env.SLICC_EMSDK, env.EMSDK, join(homedir(), 'Library/Caches/emsdk-git')].filter(
    Boolean
  );
  return roots.map((root) => join(root, 'emsdk_env.sh'));
}

async function buildEngine(out) {
  const scripts = [];
  for (const script of emsdkEnv()) if (await exists(script)) scripts.push(script);
  if (!scripts.length)
    throw new Error('the Boxedwine engine needs emsdk 5.0.7: set SLICC_EMSDK or EMSDK');
  const scratch = await mkdtemp(join(tmpdir(), 'boxedwine-'));
  try {
    const source = join(scratch, 'Boxedwine');
    await run('git', ['init', '-q', source]);
    await run('git', [
      '-C',
      source,
      'fetch',
      '-q',
      '--depth',
      '1',
      BOXEDWINE.repo,
      BOXEDWINE.commit,
    ]);
    await run('git', ['-C', source, 'checkout', '-q', 'FETCH_HEAD']);
    await run('git', ['-C', source, 'apply', BOXEDWINE.patch]);
    await run(
      'bash',
      ['-c', `source '${scripts[0]}' >/dev/null 2>&1 && make -C project/emscripten headless`],
      { cwd: source, maxBuffer: 256 * 1024 * 1024 }
    );
    await mkdir(out, { recursive: true });
    for (const name of BOXEDWINE.files)
      await copyFile(join(source, 'project/emscripten/Build/Headless', name), join(out, name));
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

export async function windowsEngine() {
  const out = join(windowsCache, 'engine');
  const given = env.SLICC_BOXEDWINE_BUILD;
  const have = async () =>
    (await Promise.all(BOXEDWINE.files.map((f) => exists(join(out, f))))).every(Boolean);
  if (given) {
    await mkdir(out, { recursive: true });
    for (const name of BOXEDWINE.files) await copyFile(join(given, name), join(out, name));
  } else if (!(await have())) await buildEngine(out);
  const files = {};
  for (const name of BOXEDWINE.files) {
    const body = await readFile(join(out, name));
    files[name] = { bytes: body.byteLength, sha256: sha256(body) };
  }
  return { dir: out, served: `${SERVED}engine/`, files };
}

export async function windowsAssets() {
  const engine = await windowsEngine();
  await download(WINE_FS, join(cacheRoot, WINE_FS.path));
  const curl = await member(CURL_WIN32, join(windowsCache, 'curl.exe'));
  const curl64 = await member(CURL_WIN64, join(windowsCache, 'curl64.exe'));
  const win64 = [DEBIAN, WINE64, ...WIN64_DEBS];
  for (const asset of win64) await download(asset, join(cacheRoot, asset.path));
  return {
    file: 'curl.exe',
    path: join(windowsCache, 'curl.exe'),
    bytes: curl.byteLength,
    sha256: sha256(curl),
    roots: [[SERVED, windowsCache]],
    images: [
      { path: WINE_FS.opfs, url: WINE_FS.opfs, bytes: WINE_FS.bytes, sha256: WINE_FS.sha256 },
    ],
    engine,
    win64: {
      file: 'curl64.exe',
      path: join(windowsCache, 'curl64.exe'),
      bytes: curl64.byteLength,
      sha256: sha256(curl64),
      roots: [
        [SERVED, windowsCache],
        ['/opt/unkernel/', join(cacheRoot, 'unkernel/')],
      ],
      images: win64.map((asset) => ({
        path: asset.opfs,
        url: asset.opfs,
        bytes: asset.bytes,
        sha256: asset.sha256,
      })),
    },
  };
}

if (argv[1] === fileURLToPath(import.meta.url)) {
  const assets = await windowsAssets();
  console.log(JSON.stringify(assets, null, 2));
}
