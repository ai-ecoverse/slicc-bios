const PROXY = { host: '127.0.0.1', port: 3128 };
const LINE_MAX = 128;
const encoder = new TextEncoder();
const decoder = new TextDecoder();

export async function readLine(reader, max = LINE_MAX) {
  let got = new Uint8Array(0);
  for (;;) {
    const at = got.indexOf(10);
    if (at >= 0) return { line: decoder.decode(got.subarray(0, at)), rest: got.subarray(at + 1) };
    if (got.length > max) return null;
    const { done, value } = await reader.read();
    if (done) return null;
    const next = new Uint8Array(got.length + value.length);
    next.set(got);
    next.set(value, got.length);
    got = next;
  }
}

async function pump(reader, writable, first) {
  const writer = writable.getWriter();
  try {
    if (first.length) await writer.write(first);
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      await writer.write(value);
    }
    await writer.close();
  } finally {
    writer.releaseLock();
  }
}

export async function relay(ctx, conn, token) {
  const reader = conn.readable.getReader();
  const head = await readLine(reader).catch(() => null);
  if (head?.line !== token) {
    reader.releaseLock();
    conn.reset();
    return false;
  }
  const proxy = await ctx.net.connect(PROXY).catch(() => null);
  if (!proxy) {
    reader.releaseLock();
    conn.reset();
    return false;
  }
  await Promise.all([
    pump(reader, proxy.writable, head.rest),
    pump(proxy.readable.getReader(), conn.writable, new Uint8Array(0)),
  ]).catch(() => {
    conn.reset();
    proxy.reset();
  });
  return true;
}

export default async function main(ctx) {
  const input = await ctx.read(0, 1024).catch(() => new Uint8Array(0));
  const token = decoder.decode(input).split('\n')[0];
  if (!/^[0-9a-f]{32,}$/.test(token)) {
    await ctx.write(2, 'slicc-runtime-net: seven starts this relay itself\n');
    return 2;
  }
  const listener = await ctx.net.listen({ host: '127.0.0.1', port: 0 });
  await ctx.write(1, encoder.encode(`${JSON.stringify({ port: listener.port })}\n`));
  for await (const conn of listener) void relay(ctx, conn, token);
  return 0;
}
