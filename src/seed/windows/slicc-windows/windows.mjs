const HELLO = 1;
const STDIN = 2;
const EOF = 3;
const SIGNAL = 5;
const ACK = 6;
const FILE = 7;
const READY = 8;
const STARTED = 16;
const STDOUT = 17;
const STDERR = 18;
const EXIT = 19;
const ERROR = 20;
const NEED = 21;
const PUT = 22;
const HEADER = 5;
const READ_MAX = 64 * 1024;
const STAGE_MAX = 1024 * 1024;
const STAGE_COUNT = 64;
const FORWARDED = ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGQUIT'];
const SIGNALS = [
  null,
  'SIGHUP',
  'SIGINT',
  'SIGQUIT',
  'SIGILL',
  'SIGTRAP',
  'SIGABRT',
  'SIGBUS',
  'SIGFPE',
  'SIGKILL',
  'SIGUSR1',
  'SIGSEGV',
  'SIGUSR2',
  'SIGPIPE',
  'SIGALRM',
  'SIGTERM',
];
const MACHINES = { 332: 'i386', 34404: 'x86_64', 43620: 'arm64', 452: 'arm' };
const USAGE = 'usage: windows <program.exe> [args...]\n';
const encoder = new TextEncoder();
const decoder = new TextDecoder();

export function frame(type, payload = new Uint8Array(0)) {
  const bytes = typeof payload === 'string' ? encoder.encode(payload) : payload;
  const out = new Uint8Array(HEADER + bytes.length);
  out[0] = type;
  new DataView(out.buffer).setUint32(1, bytes.length);
  out.set(bytes, HEADER);
  return out;
}

export function reader() {
  let buffer = new Uint8Array(0);
  return (bytes) => {
    const merged = new Uint8Array(buffer.length + bytes.length);
    merged.set(buffer);
    merged.set(bytes, buffer.length);
    buffer = merged;
    const out = [];
    while (buffer.length >= HEADER) {
      const size = new DataView(buffer.buffer, buffer.byteOffset).getUint32(1);
      if (buffer.length < HEADER + size) break;
      out.push({ type: buffer[0], payload: buffer.slice(HEADER, HEADER + size) });
      buffer = buffer.slice(HEADER + size);
    }
    return out;
  };
}

export function fileFrame(type, path, data) {
  const head = encoder.encode(JSON.stringify({ path }));
  const payload = new Uint8Array(4 + head.length + data.length);
  new DataView(payload.buffer).setUint32(0, head.length);
  payload.set(head, 4);
  payload.set(data, 4 + head.length);
  return frame(type, payload);
}

export function fileOf(payload) {
  const size = new DataView(payload.buffer, payload.byteOffset).getUint32(0);
  const { path } = JSON.parse(decoder.decode(payload.subarray(4, 4 + size)));
  return { path, data: payload.slice(4 + size) };
}

export function request(argv) {
  if (argv[1] === '--binfmt') {
    const [, , file, argv0, ...args] = argv;
    return file ? { file, argv0: argv0 ?? file, args, binfmt: true } : null;
  }
  const [, file, ...args] = argv;
  return file && file !== '--help' && file !== '-h' ? { file, args } : null;
}

export function machineOf(head) {
  if (head.length < 64 || head[0] !== 0x4d || head[1] !== 0x5a) return null;
  const view = new DataView(head.buffer, head.byteOffset, head.byteLength);
  const at = view.getUint32(0x3c, true);
  if (at + 6 > head.length) return 'dos';
  if (view.getUint32(at, true) !== 0x4550) return 'dos';
  const machine = view.getUint16(at + 4, true);
  return MACHINES[machine] ?? `machine 0x${machine.toString(16)}`;
}

export function facadeOf(env) {
  const match = /^tcp:\/\/([^:/]+):(\d+)$/.exec(env.SLICC_WINDOWS_URL ?? '');
  return match ? { host: match[1], port: Number(match[2]) } : null;
}

async function header(ctx, path) {
  const file = await ctx.open(path, { read: true });
  try {
    return await file.read(0, 4096);
  } finally {
    await file.close();
  }
}

async function refusal(ctx, path, shown) {
  const head = await header(ctx, path).catch((error) => error);
  if (head instanceof Error) return `${shown}: ${head.message}`;
  const machine = machineOf(head);
  if (!machine) return `${shown}: not a Windows program`;
  if (machine === 'i386' || machine === 'x86_64') return null;
  if (machine === 'dos') return `${shown}: a DOS program; the Windows box runs Win32 programs only`;
  return `${shown}: a ${machine} Windows program; the Windows box runs i386 and x86_64 programs only`;
}

const stampOf = (path, stat) => ({
  path,
  size: stat.size,
  mtime: Math.round(stat.mtimeMs ?? 0),
});

export async function stamps(ctx, file, cwd) {
  const out = [stampOf(file, await ctx.fs.stat(file))];
  const names = await ctx.fs.readdir(cwd).catch(() => []);
  for (const name of names.slice(0, STAGE_COUNT)) {
    const path = `${cwd === '/' ? '' : cwd}/${name}`;
    if (path === file) continue;
    const stat = await ctx.fs.stat(path).catch(() => null);
    if (stat?.isFile && stat.size <= STAGE_MAX) out.push(stampOf(path, stat));
  }
  return out;
}

async function pumpStdin(ctx, send, stop) {
  for (;;) {
    const bytes = await ctx.read(0, READ_MAX).catch(() => new Uint8Array(0));
    if (stop.aborted) return;
    if (!bytes.length) return send(EOF);
    send(STDIN, bytes);
  }
}

async function finish(ctx, end) {
  if (end.error) {
    await ctx.write(2, `windows: ${end.error}\n`);
    return 126;
  }
  const name = end.signal ? SIGNALS[end.signal] : null;
  if (!name) return end.signal ? 128 + end.signal : (end.code ?? 1);
  ctx.signals.reset(name);
  ctx.sync.kill(ctx.pid, name);
  return 128 + end.signal;
}

function sender(conn) {
  const writer = conn.writable.getWriter();
  let sending = Promise.resolve();
  const raw = (bytes) => {
    sending = sending.then(() => writer.write(bytes)).catch(() => {});
    return sending;
  };
  return { raw, send: (type, payload) => raw(frame(type, payload)) };
}

async function deliver(ctx, out, stop, { type, payload }, state) {
  if (type === NEED) {
    for (const path of JSON.parse(decoder.decode(payload)).paths)
      out.raw(fileFrame(FILE, path, await ctx.fs.readFile(path)));
    out.send(READY);
  } else if (type === STARTED && !state.pumping) {
    state.pumping = true;
    void pumpStdin(ctx, out.send, stop.signal);
  } else if (type === STDOUT || type === STDERR) {
    await ctx.write(type === STDOUT ? 1 : 2, payload);
    out.send(ACK, JSON.stringify({ n: payload.length }));
  } else if (type === PUT) {
    const put = fileOf(payload);
    await ctx.fs.writeFile(put.path, put.data).catch(async (error) => {
      await ctx.write(2, `windows: ${put.path}: ${error.message}\n`);
    });
  } else if (type === EXIT) return JSON.parse(decoder.decode(payload));
  else if (type === ERROR) return { error: decoder.decode(payload) };
  return null;
}

async function converse(ctx, conn, out) {
  const stop = new AbortController();
  const parse = reader();
  const input = conn.readable.getReader();
  const state = { pumping: false };
  let end = null;
  try {
    while (!end) {
      const { done, value } = await input.read();
      if (done) break;
      for (const message of parse(value)) {
        end = await deliver(ctx, out, stop, message, state);
        if (end) break;
      }
    }
  } finally {
    stop.abort();
    await conn.close().catch(() => {});
  }
  return end ?? { error: 'the Windows box closed the connection' };
}

async function refused(ctx, why) {
  await ctx.write(2, `windows: ${why}\n`);
  return 126;
}

export default async function main(ctx) {
  const asked = request(ctx.argv);
  if (!asked) {
    await ctx.write(2, USAGE);
    return 2;
  }
  const file = ctx.resolve(asked.file);
  const machine = await header(ctx, file).then(machineOf, () => null);
  const refusing = await refusal(ctx, file, asked.file);
  if (refusing) return refused(ctx, refusing);
  const facade = facadeOf(ctx.env);
  if (!facade) return refused(ctx, 'this kernel has no Windows box (SLICC_WINDOWS_URL is not set)');
  const conn = await ctx.net.connect(facade);
  const out = sender(conn);
  out.send(
    HELLO,
    JSON.stringify({
      v: 1,
      file,
      argv0: asked.argv0 ?? asked.file,
      args: asked.args,
      cwd: ctx.cwd,
      env: ctx.env,
      machine,
      stamps: machine === 'x86_64' ? [] : await stamps(ctx, file, ctx.cwd),
    })
  );
  for (const name of FORWARDED) ctx.signals.on(name, () => out.send(SIGNAL, name));
  return finish(ctx, await converse(ctx, conn, out));
}
