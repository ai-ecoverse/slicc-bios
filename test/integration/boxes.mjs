import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { env } from 'node:process';
import { gunzipSync } from 'node:zlib';
import { unpackTar } from 'modern-tar';

const KERNEL = 'node_modules/@ai-ecoverse/slicc-kernel';
export const TARBALL = env.SLICC_KERNEL_TARBALL;
const PINNED = JSON.parse(
  await readFile(new URL('../../src/packages/package-lock.json', import.meta.url))
).packages[KERNEL].version;
const BINFMT = [1, 195, 0];
const hasBinfmt = (version) => {
  const parts = version.split(/[.-]/).slice(0, 3).map(Number);
  for (let at = 0; at < 3; at++) if (parts[at] !== BINFMT[at]) return parts[at] > BINFMT[at];
  return true;
};
export const NEEDS_TARBALL =
  !TARBALL &&
  !hasBinfmt(PINNED) &&
  `needs SLICC_KERNEL_TARBALL, a slicc-kernel with binfmt rules by magic bytes (1.195.0 or later; seven pins ${PINNED})`;

export function debug() {
  globalThis.sliccKernelDebug = true;
}

async function versionOf(tarball) {
  const entries = await unpackTar(gunzipSync(tarball));
  const manifest = entries.find(({ header }) => header.name === 'package/package.json');
  return manifest ? JSON.parse(new TextDecoder().decode(manifest.data)).version : null;
}

export async function kernelOverrides(base, tarballPath = TARBALL) {
  if (!tarballPath) return [];
  const tarball = await readFile(tarballPath);
  const lock = JSON.parse(
    await readFile(new URL('../../src/packages/package-lock.json', import.meta.url))
  );
  lock.packages[KERNEL].resolved = new URL('/test-packages/slicc-kernel.tgz', base).href;
  lock.packages[KERNEL].version = (await versionOf(tarball)) ?? lock.packages[KERNEL].version;
  lock.packages[KERNEL].integrity =
    `sha512-${createHash('sha512').update(tarball).digest('base64')}`;
  return [
    ['/packages/package-lock.json', `${JSON.stringify(lock, null, 2)}\n`],
    ['/test-packages/slicc-kernel.tgz', tarball],
  ];
}

export async function patchedKernel(chrome) {
  for (const [path, body] of await kernelOverrides(chrome.url)) chrome.overrides.set(path, body);
}

export function place(page, path, bytes) {
  return page.evaluate(
    async (base64, path) => {
      const names = path.split('/').filter(Boolean);
      let dir = await navigator.storage.getDirectory();
      for (const part of names.slice(0, -1))
        dir = await dir.getDirectoryHandle(part, { create: true });
      const writable = await (
        await dir.getFileHandle(names.at(-1), { create: true })
      ).createWritable();
      await writable.write(Uint8Array.from(atob(base64), (c) => c.charCodeAt(0)));
      await writable.close();
    },
    Buffer.from(bytes).toString('base64'),
    path
  );
}

export async function installFiles(page, files) {
  const staged = await page.evaluate(async (files) => {
    globalThis.sliccTestInstaller ??= await globalThis.sliccInstallerClient();
    const stage = `/tmp/runtime-stage-${crypto.randomUUID()}`;
    const lines = ['set -e'];
    for (const [path, body] of Object.entries(files)) {
      const at = `${stage}${path}`;
      lines.push(`mkdir -p ${at.slice(0, at.lastIndexOf('/'))}`);
      lines.push(`printf '%s' '${btoa(body)}' | base64 -d > ${at}`);
    }
    lines.push(
      'mkdir -p /opt/slicc/runtimes',
      `cp -R ${stage}/opt/slicc/runtimes/. /opt/slicc/runtimes/`
    );
    lines.push(`rm -rf ${stage}`);
    return globalThis.sliccTestInstaller.run(['bash', '-c', lines.join('\n')], { cwd: '/' });
  }, files);
  if (staged.status) throw new Error(`installing the files failed: ${staged.stderr}`);
}

export async function removeFiles(page, path) {
  const removed = await page.evaluate(async (path) => {
    globalThis.sliccTestInstaller ??= await globalThis.sliccInstallerClient();
    return globalThis.sliccTestInstaller.run(['rm', '-rf', path], { cwd: '/' });
  }, path);
  if (removed.status) throw new Error(`removing ${path} failed: ${removed.stderr}`);
}

export function sh(page, script, cwd = '/home') {
  return page.evaluate(
    async (script, cwd) => {
      globalThis.sliccTestClient ??= await globalThis.sliccKernelClient();
      const started = performance.now();
      const result = await globalThis.sliccTestClient.run(['bash', '-c', script], { cwd });
      return { ...result, ms: Math.round(performance.now() - started) };
    },
    script,
    cwd
  );
}

export function elf(machine) {
  const head = new Uint8Array(64);
  head.set([0x7f, 0x45, 0x4c, 0x46, 2, 1, 1]);
  const view = new DataView(head.buffer);
  view.setUint16(16, 2, true);
  view.setUint16(18, machine, true);
  view.setBigUint64(32, 64n, true);
  view.setUint16(54, 56, true);
  return head;
}

export function pe(machine, magic) {
  const head = new Uint8Array(512);
  head.set([0x4d, 0x5a]);
  const view = new DataView(head.buffer);
  view.setUint32(0x3c, 0x80, true);
  head.set([0x50, 0x45, 0, 0], 0x80);
  view.setUint16(0x84, machine, true);
  view.setUint16(0x98, magic, true);
  view.setUint16(0x98 + 68, 3, true);
  return head;
}

export function macho(type, subtype) {
  const head = new Uint8Array(32);
  head.set([0xcf, 0xfa, 0xed, 0xfe]);
  const view = new DataView(head.buffer);
  view.setUint32(4, type, true);
  view.setUint32(8, subtype, true);
  return head;
}

export function fat(arches) {
  const head = new Uint8Array(8 + arches.length * 20);
  const view = new DataView(head.buffer);
  view.setUint32(0, 0xcafebabe, false);
  view.setUint32(4, arches.length, false);
  arches.forEach(([type, subtype], i) => {
    view.setUint32(8 + i * 20, type, false);
    view.setUint32(12 + i * 20, subtype, false);
  });
  return head;
}

const line = (label, name) =>
  `  Install / Update → Optional packages → ${label}, or: pnpm add -g @ai-ecoverse/${name}`;
const LINUX = line('Linux', 'slicc-linux');
const DEBIAN = line('Debian Linux root image', 'slicc-debian');
const BOX64 = line('x86-64 Linux (box64)', 'slicc-box64');
const WINDOWS = line('Windows', 'slicc-windows');
const WINE = line('64-bit Windows (Wine)', 'wine64-fs');
const MACOS = line('macOS', 'slicc-darwin');

export const PROGRAMS = {
  'hello-aarch64': {
    bytes: elf(183),
    says: ['a Linux program (ELF 64-bit aarch64, static). Seven can run it with Linux:', LINUX],
  },
  'hello-x86_64': {
    bytes: elf(62),
    says: [
      'a Linux program (ELF 64-bit x86-64, static). Seven can run it with Linux, Debian Linux root image and x86-64 Linux (box64):',
      LINUX,
      DEBIAN,
      BOX64,
    ],
  },
  'hello64.exe': {
    bytes: pe(0x8664, 0x20b),
    says: [
      'a Windows program (PE32+ x86-64, console). Seven can run it with Windows, Linux, Debian Linux root image, x86-64 Linux (box64) and 64-bit Windows (Wine):',
      WINDOWS,
      LINUX,
      DEBIAN,
      BOX64,
      WINE,
    ],
  },
  'hello32.exe': {
    bytes: pe(0x14c, 0x10b),
    says: ['a Windows program (PE32 i386, console). Seven can run it with Windows:', WINDOWS],
  },
  'hello-arm64': {
    bytes: macho(0x100000c, 0),
    says: ['a macOS program (Mach-O 64-bit arm64). Seven can run it with macOS:', MACOS],
  },
  'hello-fat': {
    bytes: fat([
      [0x1000007, 3],
      [0x100000c, 0],
    ]),
    says: [
      'a macOS program (Mach-O universal: x86-64, arm64). Seven can run it with macOS:',
      MACOS,
    ],
  },
  'hello-arm64e': {
    bytes: macho(0x100000c, 0x80000002),
    says: [
      "a macOS program (Mach-O 64-bit arm64e). Seven can't run it: arm64e is Apple's own ABI, which only Apple's system binaries use.",
    ],
  },
};

export function missingText(argv0, name) {
  const [first, ...rest] = PROGRAMS[name].says;
  return [`${argv0}: ${first}`, ...rest, ''].join('\n');
}
