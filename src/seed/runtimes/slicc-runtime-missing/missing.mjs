const HEAD_SIZE = 4096;
const INTERP_MAX = 4096;
const PHDR_MAX = 64 * 1024;
const FAT_MAX = 30;
const PT_INTERP = 3;
const CPU_ARM64 = 0x0100000c;
const INSTALLED = '/opt/slicc/runtimes/node_modules';
const USAGE = 'usage: slicc-runtime-missing <program> [args...]\n';
const latin1 = new TextDecoder('latin1');

const ELF_MACHINES = {
  3: 'i386',
  8: 'mips',
  20: 'ppc',
  21: 'ppc64',
  22: 's390x',
  40: 'arm',
  62: 'x86_64',
  183: 'aarch64',
  243: 'riscv',
  258: 'loongarch',
};
const PE_MACHINES = { 332: 'i386', 452: 'arm', 34404: 'x86_64', 43620: 'arm64', 42561: 'arm64ec' };
const MACHO_CPUS = {
  7: 'i386',
  12: 'arm',
  18: 'ppc',
  16777223: 'x86_64',
  16777228: 'arm64',
  33554444: 'arm64_32',
};

export const PACKAGES = {
  'slicc-linux': { package: '@ai-ecoverse/slicc-linux', label: 'Linux' },
  'slicc-alpine': { package: '@ai-ecoverse/slicc-alpine', label: 'Alpine Linux root image' },
  'slicc-debian': { package: '@ai-ecoverse/slicc-debian', label: 'Debian Linux root image' },
  'slicc-box64': { package: '@ai-ecoverse/slicc-box64', label: 'x86-64 Linux (box64)' },
  'slicc-windows': { package: '@ai-ecoverse/slicc-windows', label: 'Windows' },
  'wine64-fs': { package: '@ai-ecoverse/wine64-fs', label: '64-bit Windows (Wine)' },
  'slicc-darwin': { package: '@ai-ecoverse/slicc-darwin', label: 'macOS' },
};
const WIN64 = ['slicc-windows', 'slicc-linux', 'slicc-debian', 'slicc-box64', 'wine64-fs'];
const ROOT_OF = { musl: 'slicc-alpine', glibc: 'slicc-debian' };

const viewOf = (head) => new DataView(head.buffer, head.byteOffset, head.byteLength);
const big = (view, at, wide, little) =>
  wide ? Number(view.getBigUint64(at, little)) : view.getUint32(at, little);

export function libcOf(interp) {
  if (/ld-musl-/.test(interp)) return 'musl';
  if (/ld-linux|ld64\.so|ld\.so/.test(interp)) return 'glibc';
  if (/\/system\/bin\/linker/.test(interp)) return 'bionic';
  return 'other';
}

function table(view, wide, little) {
  return wide
    ? {
        phoff: big(view, 32, true, little),
        phentsize: view.getUint16(54, little),
        phnum: view.getUint16(56, little),
      }
    : {
        phoff: view.getUint32(28, little),
        phentsize: view.getUint16(42, little),
        phnum: view.getUint16(44, little),
      };
}

export async function interpOf(head, read) {
  const wide = head[4] === 2;
  const little = head[5] !== 2;
  if (head.length < (wide ? 64 : 52)) return undefined;
  const { phoff, phentsize, phnum } = table(viewOf(head), wide, little);
  const end = phoff + phnum * phentsize;
  if (phentsize < (wide ? 56 : 32) || end > PHDR_MAX) return undefined;
  const headers = end > head.length ? await read(0, end) : head;
  if (headers.length < end) return undefined;
  const view = viewOf(headers);
  for (let i = 0; i < phnum; i++) {
    const at = phoff + i * phentsize;
    if (view.getUint32(at, little) !== PT_INTERP) continue;
    const offset = big(view, at + (wide ? 8 : 4), wide, little);
    const size = Math.min(big(view, at + (wide ? 32 : 16), wide, little), INTERP_MAX);
    const bytes = await read(offset, size);
    if (bytes.length < size) return undefined;
    const nul = bytes.indexOf(0);
    return latin1.decode(nul >= 0 ? bytes.subarray(0, nul) : bytes);
  }
  return null;
}

async function elf(head, read) {
  const wide = head[4] === 2;
  const little = head[5] !== 2;
  const number = viewOf(head).getUint16(18, little);
  const interp = await interpOf(head, read).catch(() => undefined);
  return {
    format: 'elf',
    os: 'Linux',
    bits: wide ? 64 : 32,
    machine: ELF_MACHINES[number] ?? `machine ${number}`,
    interp,
    linking: interp === undefined ? 'unknown' : interp ? 'dynamic' : 'static',
    libc: interp ? libcOf(interp) : null,
  };
}

function pe(head) {
  const view = viewOf(head);
  const base = { format: 'pe', os: 'Windows' };
  if (head.length < 64) return { ...base, kind: 'mz', machine: null, bits: null };
  const at = view.getUint32(0x3c, true);
  if (at + 24 > head.length || view.getUint32(at, true) !== 0x4550)
    return { ...base, os: 'DOS', kind: 'dos', machine: null, bits: null };
  const number = view.getUint16(at + 4, true);
  const characteristics = view.getUint16(at + 22, true);
  const optional = at + 24;
  const magic = optional + 2 <= head.length ? view.getUint16(optional, true) : 0;
  const plus = magic === 0x20b;
  const subsystemAt = optional + 68;
  const subsystem =
    subsystemAt + 2 <= head.length
      ? ({ 1: 'native', 2: 'gui', 3: 'console', 9: 'wince', 10: 'efi' }[
          view.getUint16(subsystemAt, true)
        ] ?? 'other')
      : null;
  const clrAt = optional + (plus ? 224 : 208);
  return {
    ...base,
    kind: plus ? 'pe32+' : magic === 0x10b ? 'pe32' : 'pe',
    bits: plus ? 64 : magic === 0x10b ? 32 : null,
    machine: PE_MACHINES[number] ?? `machine 0x${number.toString(16)}`,
    subsystem,
    dll: (characteristics & 0x2000) !== 0,
    dotnet: clrAt + 4 <= head.length ? view.getUint32(clrAt, true) !== 0 : false,
  };
}

function cpuOf(cpu, subtype) {
  if (cpu === CPU_ARM64) return (subtype & 0xff) === 2 ? 'arm64e' : 'arm64';
  return MACHO_CPUS[cpu] ?? `cpu 0x${cpu.toString(16)}`;
}

function thin(head, little, bits) {
  const view = viewOf(head);
  return {
    format: 'macho',
    os: 'macOS',
    bits,
    machine: cpuOf(view.getUint32(4, little), view.getUint32(8, little)),
  };
}

function fat(head, wide) {
  const view = viewOf(head);
  const count = view.getUint32(4);
  if (count === 0 || count > FAT_MAX) return null;
  const size = wide ? 32 : 20;
  const arches = [];
  for (let i = 0; i < count && 8 + (i + 1) * size <= head.length; i++) {
    const at = 8 + i * size;
    arches.push(cpuOf(view.getUint32(at), view.getUint32(at + 4)));
  }
  return {
    format: 'macho-fat',
    os: 'macOS',
    arches,
    machine: arches.includes('arm64') ? 'arm64' : (arches[0] ?? null),
  };
}

function macho(head) {
  if (head.length < 16) return null;
  const view = viewOf(head);
  const magic = view.getUint32(0);
  if (magic === 0xcafebabe || magic === 0xcafebabf) return fat(head, magic === 0xcafebabf);
  const le = view.getUint32(0, true);
  if (le === 0xfeedfacf) return thin(head, true, 64);
  if (le === 0xfeedface) return thin(head, true, 32);
  if (magic === 0xfeedfacf) return thin(head, false, 64);
  if (magic === 0xfeedface) return thin(head, false, 32);
  return null;
}

export async function sniff(head, read) {
  if (head.length < 2) return null;
  const magic = head.length >= 20 && head[0] === 0x7f && head[1] === 0x45;
  if (magic && head[2] === 0x4c && head[3] === 0x46) return elf(head, read);
  if (head[0] === 0x4d && head[1] === 0x5a) return pe(head);
  return macho(head);
}

const LABELS = { x86_64: 'x86-64' };
const label = (machine) => LABELS[machine] ?? machine;
const PE_NAMES = { 'pe32+': 'PE32+', pe32: 'PE32', pe: 'PE' };

function describeElf(info) {
  const parts = [`ELF ${info.bits}-bit ${label(info.machine)}`];
  if (info.linking === 'static') parts.push('static');
  if (info.linking === 'dynamic')
    parts.push(info.libc !== 'other' ? `dynamic, ${info.libc}` : 'dynamic');
  return parts.join(', ');
}

function describePe(info) {
  if (info.kind === 'dos') return 'MS-DOS executable';
  if (info.kind === 'mz') return 'MZ executable';
  const parts = [`${PE_NAMES[info.kind]} ${label(info.machine)}`];
  if (info.subsystem === 'console' || info.subsystem === 'gui') parts.push(info.subsystem);
  if (info.dll) parts.push('DLL');
  if (info.dotnet) parts.push('.NET');
  return parts.join(', ');
}

export function describe(info) {
  if (info.format === 'elf') return describeElf(info);
  if (info.format === 'pe') return describePe(info);
  if (info.format === 'macho') return `Mach-O ${info.bits}-bit ${label(info.machine)}`;
  return `Mach-O universal: ${info.arches.map(label).join(', ')}`;
}

function linux(info) {
  if (info.machine === 'x86_64' && info.bits === 64)
    return { needs: ['slicc-linux', 'slicc-debian', 'slicc-box64'] };
  if (info.machine !== 'aarch64' || info.bits !== 64)
    return { cannot: 'seven runs 64-bit aarch64 and x86-64 Linux programs only' };
  if (info.linking !== 'dynamic') return { needs: ['slicc-linux'] };
  const root = ROOT_OF[info.libc];
  if (root) return { needs: ['slicc-linux', root] };
  return { cannot: `its dynamic linker ${info.interp} is in neither root image` };
}

function windows(info) {
  if (info.kind === 'dos' || info.kind === 'mz')
    return { cannot: 'seven runs Win32 and Win64 programs only' };
  if (info.kind === 'pe32' && info.machine === 'i386') return { needs: ['slicc-windows'] };
  if (info.kind === 'pe32+' && info.machine === 'x86_64') return { needs: [...WIN64] };
  return { cannot: 'seven runs i386 and x86-64 Windows programs only' };
}

function mac(info) {
  if (info.machine === 'arm64') return { needs: ['slicc-darwin'] };
  if (info.machine === 'arm64e')
    return { cannot: "arm64e is Apple's own ABI, which only Apple's system binaries use" };
  return { cannot: 'seven runs arm64 macOS programs only' };
}

export function requirements(info) {
  if (info.format === 'elf') return linux(info);
  if (info.format === 'pe') return windows(info);
  return mac(info);
}

export function explain(argv0, info, installed = () => false) {
  if (!info) return `${argv0}: seven doesn't know how to run this file\n`;
  const what = `${argv0}: a ${info.os} program (${describe(info)})`;
  const asked = requirements(info);
  if (asked.cannot) return `${what}. Seven can't run it: ${asked.cannot}.\n`;
  const wanted = asked.needs.map((need) => PACKAGES[need]);
  const absent = wanted.filter((entry) => !installed(entry.package));
  const listed = absent.length ? absent : wanted;
  const labels = listed.map((entry) => entry.label);
  const joined =
    labels.length > 1 ? `${labels.slice(0, -1).join(', ')} and ${labels.at(-1)}` : labels[0];
  return [
    `${what}. Seven can run it with ${joined}:`,
    ...listed.map(
      (entry) =>
        `  Install / Update → Optional packages → ${entry.label}, or: pnpm add -g ${entry.package}`
    ),
    '',
  ].join('\n');
}

export function request(argv) {
  if (argv[1] === '--binfmt') {
    const [, , file, argv0] = argv;
    return file ? { file, argv0: argv0 ?? file } : null;
  }
  return argv[1] ? { file: argv[1], argv0: argv[1] } : null;
}

async function inspect(ctx, path) {
  const file = await ctx.open(path, { read: true });
  try {
    const head = await file.read(0, HEAD_SIZE);
    return await sniff(head, (at, length) => file.read(at, length));
  } finally {
    await file.close();
  }
}

async function installedIn(ctx) {
  const names = new Set();
  for (const name of Object.values(PACKAGES).map((entry) => entry.package)) {
    const found = await ctx.fs.stat(`${INSTALLED}/${name}/package.json`).then(
      () => true,
      () => false
    );
    if (found) names.add(name);
  }
  return (name) => names.has(name);
}

export default async function main(ctx) {
  const asked = request(ctx.argv);
  if (!asked) {
    await ctx.write(2, USAGE);
    return 2;
  }
  const path = ctx.resolve(asked.file);
  const info = await inspect(ctx, path).catch((error) => error);
  if (info instanceof Error) {
    const why = info.message.startsWith(`${path}: `)
      ? info.message.slice(path.length + 2)
      : info.message;
    await ctx.write(2, `${asked.argv0}: ${why}\n`);
    return 126;
  }
  await ctx.write(2, explain(asked.argv0, info, await installedIn(ctx)));
  return 126;
}
