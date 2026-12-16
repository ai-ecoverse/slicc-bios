import { createServer } from 'node:http';

async function loopback(handle) {
  const server = createServer(handle);
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  return `http://localhost:${server.address().port}`;
}

export async function provider(mode, mark) {
  const callback = `${await loopback((req, res) => {
    if (req.method === 'OPTIONS' || req.method === 'POST') {
      mark('canary-hit');
      return res.writeHead(403).end();
    }
    if (req.method !== 'GET' || req.url !== '/ack') return res.writeHead(404).end();
    mark('callback-get');
    res.writeHead(200).end();
  })}/ack`;
  const origin = await loopback((req, res) => {
    const url = new URL(req.url, 'http://localhost');
    if (req.method === 'GET' && url.pathname === '/authorize') {
      if (url.searchParams.get('redirect_uri') !== callback || !url.searchParams.get('state'))
        return res.writeHead(400).end();
      mark('authorize');
      return res.writeHead(302, { location: `${confirmOrigin}/confirm${url.search}` }).end();
    }
    if (req.method === 'GET' && url.pathname === '/confirm') {
      mark('confirm');
      const state =
        mode === 'state' ? "'wrong-state'" : "new URL(location.href).searchParams.get('state')";
      return res
        .writeHead(200, { 'content-type': 'text/html', 'cache-control': 'no-store' })
        .end(`<!doctype html><title>Synthetic confirmation</title><script>
        const callback = ${JSON.stringify(callback)};
        fetch(callback, { method: 'POST', credentials: 'omit', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ state: ${state}, authToken: 'inert-native-fixture-only' }) }).then(reply => {
          navigator.sendBeacon(reply.status === 200 ? '/post-ok' : '/post-other');
          if (reply.status === 200) location.replace(callback);
        }, () => navigator.sendBeacon('/post-failed'));
      </script>`);
    }
    if (req.method === 'POST' && ['/post-ok', '/post-other', '/post-failed'].includes(req.url)) {
      mark(req.url.slice(1));
      return res.writeHead(204).end();
    }
    res.writeHead(404).end();
  });
  const confirmOrigin = mode === 'origin' ? origin.replace('localhost', '127.0.0.1') : origin;
  const name = { valid: 'syn-ok', state: 'syn-state', origin: 'syn-origin' }[mode];
  const variable = name.toUpperCase().replace('-', '_') + '_FIXTURE';
  const timeoutMinutes = mode === 'origin' ? 1 : 10;
  return {
    timeoutMs: timeoutMinutes * 60000,
    name,
    variable,
    confirmOrigin,
    config: `[providers.${name}]
name = "Synthetic native acceptance"
env = ["${variable}"]
cors_origins = ["${origin}"]
[providers.${name}.oauth]
mode = "loopback"
flow = "implicit"
authorize_url = "${origin}/authorize?client_id={client_id}&redirect_uri={redirect_uri}&state={state}"
client_id = "native-fixture"
redirect_uri = "${callback}"
capture = { at = "callback", from = "body", param = "authToken" }
timeout = "${timeoutMinutes}m"
`,
  };
}
