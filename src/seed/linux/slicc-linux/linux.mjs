const HELLO = 1;
const STDIN = 2;
const EOF = 3;
const RESIZE = 4;
const SIGNAL = 5;
const ACK = 6;
const STARTED = 16;
const STDOUT = 17;
const STDERR = 18;
const EXIT = 19;
const ERROR = 20;
const HEADER = 5;
const READ_MAX = 64 * 1024;
const FORWARDED = ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGQUIT', 'SIGUSR1', 'SIGUSR2'];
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
const MACHINES = { 183: 'aarch64', 62: 'x86_64', 40: 'arm', 3: 'i386', 243: 'riscv' };
const USAGE = 'usage: linux <program> [args...]\n';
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

export function request(argv) {
  if (argv[1] === '--binfmt') {
    const [, , file, argv0, ...args] = argv;
    return file ? { file, argv0: argv0 ?? file, args, binfmt: true } : null;
  }
  const [, file, ...args] = argv;
  return file && file !== '--help' && file !== '-h' ? { file, args } : null;
}

export function machineOf(head) {
  if (head.length < 20 || head[0] !== 0x7f || head[1] !== 0x45) return null;
  if (head[2] !== 0x4c || head[3] !== 0x46) return null;
  const machine = head[18] | (head[19] << 8);
  return MACHINES[machine] ?? `machine ${machine}`;
}

export function facadeOf(env) {
  const match = /^tcp:\/\/([^:/]+):(\d+)$/.exec(env.SLICC_LINUX_URL ?? '');
  return match ? { host: match[1], port: Number(match[2]) } : null;
}

async function header(ctx, path) {
  const file = await ctx.open(path, { read: true });
  try {
    return await file.read(0, 20);
  } finally {
    await file.close();
  }
}

async function refusal(ctx, asked) {
  if (!asked.file.includes('/')) return null;
  const path = ctx.resolve(asked.file);
  const head = await header(ctx, path).catch((error) => error);
  if (head instanceof Error) return `${asked.file}: ${head.message}`;
  const machine = machineOf(head);
  if (!machine) return asked.binfmt ? `${asked.file}: not an ELF file` : null;
  if (machine === 'aarch64') return null;
  return `${asked.file}: a ${machine} ELF; the Linux box runs aarch64 programs only`;
}

function deliver(ctx, send) {
  return async ({ type, payload }) => {
    if (type === STDOUT || type === STDERR) {
      await ctx.write(type === STDOUT ? 1 : 2, payload);
      send(ACK, JSON.stringify({ n: payload.length }));
      return null;
    }
    if (type === EXIT) return JSON.parse(decoder.decode(payload));
    if (type === ERROR) return { error: decoder.decode(payload) };
    return null;
  };
}

async function pumpStdin(ctx, send, stop) {
  for (;;) {
    const bytes = await ctx.read(0, READ_MAX).catch(() => new Uint8Array(0));
    if (stop.aborted) return;
    if (!bytes.length) return send(EOF);
    send(STDIN, bytes);
  }
}

async function size(ctx) {
  return ctx.tty.size(1).catch(() => ctx.tty.size(0).catch(() => ({ columns: 80, rows: 24 })));
}

async function finish(ctx, end) {
  if (end.error) {
    await ctx.write(2, `linux: ${end.error}\n`);
    return 126;
  }
  const name = end.signal ? SIGNALS[end.signal] : null;
  if (!name) return end.signal ? 128 + end.signal : (end.code ?? 1);
  ctx.signals.reset(name);
  ctx.sync.kill(ctx.pid, name);
  return 128 + end.signal;
}

export default async function main(ctx) {
  const asked = request(ctx.argv);
  if (!asked) {
    await ctx.write(2, USAGE);
    return 2;
  }
  const refused = await refusal(ctx, asked);
  if (refused) {
    await ctx.write(2, `linux: ${refused}\n`);
    return 126;
  }
  const facade = facadeOf(ctx.env);
  if (!facade) {
    await ctx.write(2, 'linux: this kernel has no Linux box (SLICC_LINUX_URL is not set)\n');
    return 126;
  }
  const tty = (await ctx.isatty(0)) && (await ctx.isatty(1));
  const conn = await ctx.net.connect(facade);
  const writer = conn.writable.getWriter();
  let sending = Promise.resolve();
  const send = (type, payload) => {
    sending = sending.then(() => writer.write(frame(type, payload))).catch(() => {});
    return sending;
  };
  const { columns: cols, rows } = tty ? await size(ctx) : { columns: 0, rows: 0 };
  const file = asked.file.includes('/') ? ctx.resolve(asked.file) : asked.file;
  send(
    HELLO,
    JSON.stringify({
      v: 1,
      file,
      argv0: asked.argv0,
      args: asked.args,
      cwd: ctx.cwd,
      env: ctx.env,
      tty,
      cols,
      rows,
    })
  );
  for (const name of FORWARDED) ctx.signals.on(name, () => send(SIGNAL, name));
  if (tty) {
    ctx.signals.on('SIGWINCH', async () => {
      const now = await size(ctx);
      send(RESIZE, JSON.stringify({ cols: now.columns, rows: now.rows }));
    });
    await ctx.tty.setRaw(0, true);
  }
  const stop = new AbortController();
  const handle = deliver(ctx, send);
  const parse = reader();
  const input = conn.readable.getReader();
  let end = null;
  let pumping = false;
  try {
    while (!end) {
      const { done, value } = await input.read();
      if (done) break;
      for (const message of parse(value)) {
        if (message.type === STARTED && !pumping) {
          pumping = true;
          void pumpStdin(ctx, send, stop.signal);
        }
        end = (await handle(message)) ?? end;
        if (end) break;
      }
    }
  } finally {
    stop.abort();
    if (tty) await ctx.tty.setRaw(0, false).catch(() => {});
    await conn.close().catch(() => {});
  }
  return finish(ctx, end ?? { error: 'the Linux box closed the connection' });
}
