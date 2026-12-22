import { createServer } from 'node:http';
import { download } from '../../node_modules/@ai-ecoverse/slicc-shared-web/harness/cdn.mjs';

const PACE = 50;

export async function slowTarballs(pattern, chunkOf) {
  const served = [];
  const server = createServer(async (request, response) => {
    const url = decodeURIComponent(request.url.slice(1));
    const body = await download(url).catch(() => null);
    if (!body) return response.writeHead(404).end();
    response.writeHead(200, {
      'access-control-allow-origin': '*',
      'content-type': 'application/gzip',
      'content-length': String(body.length),
    });
    const started = Date.now();
    const chunk = chunkOf(body.length, PACE);
    for (let at = 0; at < body.length && !response.destroyed; at += chunk) {
      response.write(body.subarray(at, at + chunk));
      await new Promise((resolve) => setTimeout(resolve, PACE));
    }
    response.end(() => served.push({ url, bytes: body.length, ms: Date.now() - started }));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return {
    served,
    close: () => server.close(),
    route: (url) =>
      pattern.test(new URL(url).pathname)
        ? `http://127.0.0.1:${port}/${encodeURIComponent(url)}`
        : null,
  };
}
