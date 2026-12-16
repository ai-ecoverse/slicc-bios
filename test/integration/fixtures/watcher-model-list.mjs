const enc = new TextEncoder();
const listing = JSON.stringify({
  object: 'list',
  data: [{ id: 'watcher-fixture', object: 'model', context_length: 32768 }],
});

async function answer(ctx, conn) {
  const reader = conn.readable.getReader();
  const writer = conn.writable.getWriter();
  let line = '';
  try {
    while (!line.includes('\n') && line.length < 512) {
      const { done, value } = await reader.read();
      if (done) return;
      line += new TextDecoder().decode(value.subarray(0, 512 - line.length));
    }
    const models =
      /^GET (?:http:\/\/[0-9]+\.kernel\.localhost)?\/v1\/models HTTP\/1\.[01]\r?\n/.test(line);
    const body = models ? listing : '';
    await writer.write(
      enc.encode(
        `HTTP/1.1 ${models ? '200 OK' : '404 Not Found'}\r\nContent-Type: application/json\r\nContent-Length: ${body.length}\r\nConnection: close\r\n\r\n${body}`
      )
    );
    await ctx.write(1, models ? 'listed\n' : 'unexpected\n');
  } finally {
    await writer.close().catch(() => undefined);
    conn.close();
  }
}

export default async function main(ctx) {
  if (ctx.argv[1] !== 'serve') return;
  const listener = await ctx.net.listen({ host: '127.0.0.1', port: 0 });
  await ctx.write(1, `listening ${listener.port}\n`);
  for (;;) void answer(ctx, await listener.accept()).catch(() => undefined);
}
