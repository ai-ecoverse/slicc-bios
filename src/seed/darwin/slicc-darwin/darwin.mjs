const HELLO = 1;
const STDIN = 2;
const EOF = 3;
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
const USAGE = 'usage: darwin <program> [args...]\n';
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

export function machOOf(head) {
  if (head.length < 12) return null;
  const view = new DataView(head.buffer, head.byteOffset, head.byteLength);
  if (view.getUint32(0) === 0xcafebabe) return 'fat';
  if (view.getUint32(0, true) !== 0xfeedfacf) return null;
  const cpu = view.getUint32(4, true);
  const sub = view.getUint32(8, true) & 0xff;
  if (cpu === 0x0100000c) return sub === 2 ? 'arm64e' : 'arm64';
  if (cpu === 0x01000007) return 'x86_64';
  return `cpu ${cpu.toString(16)}`;
}

export function facadeOf(env) {
  const match = /^tcp:\/\/([^:/]+):(\d+)$/.exec(env.SLICC_DARWIN_URL ?? '');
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
  const kind = machOOf(head);
  if (!kind) return `${asked.file}: not a Mach-O file`;
  if (kind === 'arm64' || kind === 'fat') return null;
  if (kind === 'arm64e')
    return `${asked.file}: an arm64e Mach-O (Apple's own ABI); the Darwin box runs arm64 programs only`;
  return `${asked.file}: a ${kind} Mach-O; the Darwin box runs arm64 programs only`;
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

async function finish(ctx, end) {
  if (end.error) {
    await ctx.write(2, `darwin: ${end.error}\n`);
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
    await ctx.write(2, `darwin: ${refused}\n`);
    return 126;
  }
  const facade = facadeOf(ctx.env);
  if (!facade) {
    await ctx.write(2, 'darwin: this kernel has no Darwin box (SLICC_DARWIN_URL is not set)\n');
    return 126;
  }
  const conn = await ctx.net.connect(facade);
  const writer = conn.writable.getWriter();
  let sending = Promise.resolve();
  const send = (type, payload) => {
    sending = sending.then(() => writer.write(frame(type, payload))).catch(() => {});
    return sending;
  };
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
      tty: false,
    })
  );
  for (const name of FORWARDED) ctx.signals.on(name, () => send(SIGNAL, name));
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
    await conn.close().catch(() => {});
  }
  return finish(ctx, end ?? { error: 'the Darwin box closed the connection' });
}
