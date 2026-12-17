import assert from 'node:assert/strict';
import { createServer, request } from 'node:http';
import { createInterface } from 'node:readline';
import { test } from 'node:test';
import { boot, ready, run } from './bios.mjs';
import { attach, HOST_CDP } from './cli.mjs';
import { chrome, cli, fixture, knownHosts, linked, shell } from './link-fixture.mjs';
import { shoot } from './shots.mjs';

async function installHttptest(page) {
  const { readFile } = await import('node:fs/promises');
  const files = {
    'node_modules/httptest/package.json': (
      await readFile(new URL('package.json', fixture))
    ).toString('base64'),
    'node_modules/httptest/bin/httptest.wasm': (
      await readFile(new URL('bin/httptest.wasm', fixture))
    ).toString('base64'),
  };
  await page.evaluate(async (files) => {
    for (const [path, data] of Object.entries(files)) {
      const names = path.split('/');
      const name = names.pop();
      let dir = await navigator.storage.getDirectory();
      for (const part of names) dir = await dir.getDirectoryHandle(part, { create: true });
      const writable = await (await dir.getFileHandle(name, { create: true })).createWritable();
      await writable.write(Uint8Array.from(atob(data), (c) => c.charCodeAt(0)));
      await writable.close();
    }
  }, files);
}

function kernelGet(port, host, path, method = 'GET', body) {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, path, method, headers: { host } }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => resolve([res.statusCode, Buffer.concat(chunks).toString()]));
    });
    req.on('error', reject);
    req.end(body);
  });
}

test('links the real slicc CLI over stdio signaling, and kernel curl reaches its loopback over raw TCP and the http kind, also as host.slicc.internal', {
  skip: !cli,
}, async (t) => {
  const big = Buffer.alloc(1024 * 1024, 'x');
  const server = createServer((request, response) => {
    response.setHeader('content-type', 'text/plain');
    if (request.url === '/upload') {
      let received = 0;
      request.on('data', (chunk) => {
        received += chunk.length;
      });
      request.on('end', () => response.end(`got ${request.method} ${received}\n`));
      return;
    }
    response.end(request.url === '/big' ? big : `cli ${request.method} ${request.url}\n`);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const { port } = server.address();
  const page = await chrome.page(t);
  await boot(page);
  await ready(page);
  const node = attach(cli, ['--signal', 'stdio', '--name', 'ref-node', '--no-kernel'], {
    stdio: ['pipe', 'pipe', 'inherit'],
  });
  t.after(() => node.kill());
  const seen = [];
  await page.expose('sliccLinkSend', (message) => {
    seen.push(message.t);
    node.stdin.write(`${JSON.stringify(message)}\n`);
  });
  const refused = [];
  let relayed = Promise.resolve();
  await new Promise((answered, failed) => {
    const lines = createInterface({ input: node.stdout });
    const timer = setTimeout(
      () => failed(new Error(`no answer from the CLI within 60 s; relayed ${seen.join(' ')}`)),
      60000
    );
    lines.on('close', () => {
      clearTimeout(timer);
      failed(new Error(`the CLI closed its output before an answer; relayed ${seen.join(' ')}`));
    });
    lines.on('line', (line) => {
      const message = JSON.parse(line);
      seen.push(`node:${message.t}`);
      relayed = relayed.then(() =>
        page
          .evaluate((line) => globalThis.sliccLinkReceive(line), line)
          .catch((error) => refused.push(`${message.t}: ${error.message}`))
      );
      if (message.t !== 'answer') return;
      clearTimeout(timer);
      answered();
    });
  });
  const linked = () =>
    document
      .querySelector('slicc-app')
      .model.network.status()
      .links?.devices.some((d) => d.name === 'ref-node' && d.state === 'connected');
  await page.within(60000, linked).catch(async (error) => {
    throw new Error(
      `the CLI never linked: ${error.message}\nrelayed ${seen.join(' ')}, refused ${JSON.stringify(refused)}\ndevices ${JSON.stringify(await page.evaluate(() => document.querySelector('slicc-app').model.network.status().links?.devices))}`
    );
  });
  const url = `http://ref-node.slicc.internal:${port}`;
  const raw = await shell(
    page,
    `for i in 1 2 3 4 5 6 7 8 9 10; do curl -s --noproxy '*' ${url}/raw && break; sleep 1; done`,
    'cli-raw'
  );
  assert.deepEqual(raw, { code: '0', out: 'cli GET /raw' });
  const size = await shell(page, `curl -s --noproxy '*' ${url}/big | wc -c`, 'cli-big');
  assert.deepEqual(size, { code: '0', out: String(big.length) });
  const http = await shell(page, `curl -s -X POST --data-binary hello ${url}/http`, 'cli-http');
  assert.deepEqual(http, { code: '0', out: 'cli POST /http' });
  const httpBig = await shell(page, `curl -s ${url}/big | wc -c`, 'cli-http-big');
  assert.deepEqual(httpBig, { code: '0', out: String(big.length) });
  const upload = await shell(
    page,
    `head -c 8388608 /dev/zero > /tmp/upload.bin && curl -s -T /tmp/upload.bin ${url}/upload`,
    'cli-http-upload'
  );
  assert.deepEqual(upload, { code: '0', out: 'got PUT 8388608' });
  const host = await shell(page, `curl -s http://host.slicc.internal:${port}/host`, 'cli-host');
  assert.deepEqual(host, { code: '0', out: 'cli GET /host' });
  assert.equal(seen[0], 'node:hello');
  for (const step of ['offer', 'candidate', 'node:answer']) assert.ok(seen.includes(step), step);
  assert.ok(seen.indexOf('offer') < seen.indexOf('node:answer'));
});

test("the real slicc CLI in these tests never reaches the host's debugging ports 9222–9229: its discovery is off, and without any --deny it refuses seven every one of them this test can listen on, and a decoy debugging port, before a connection is made", {
  skip: !cli,
}, async (t) => {
  const listen = async (name, port = 0) => {
    const hits = [];
    const server = createServer((request, response) => response.end(`${name} ${request.url}\n`));
    server.on('connection', () => hits.push(name));
    const bound = await new Promise((resolve) => {
      server.once('error', () => resolve(false));
      server.listen(port, '127.0.0.1', () => resolve(true));
    });
    if (!bound) return null;
    t.after(() => server.close());
    return { hits, port: server.address().port };
  };
  const open = await listen('open');
  const decoy = await listen('decoy');
  const debug = [];
  for (const port of HOST_CDP) {
    const held = await listen(`debug ${port}`, port);
    if (held) debug.push(held);
  }
  assert.ok(debug.length, 'every port 9222–9229 is taken on this machine, so none can be tried');
  const page = await chrome.page(t);
  await boot(page);
  await ready(page);
  const said = [];
  const node = attach(cli, ['--signal', 'stdio', '--name', 'ref-node', '--no-kernel'], {
    stdio: ['pipe', 'pipe', 'pipe'],
    env: { ...process.env, SLICC_DEBUG: '1', SLICC_PROTECTED_PORTS: String(decoy.port) },
  });
  t.after(() => node.kill());
  createInterface({ input: node.stderr }).on('line', (line) => said.push(line));
  await page.expose('sliccLinkSend', (message) => node.stdin.write(`${JSON.stringify(message)}\n`));
  createInterface({ input: node.stdout }).on('line', (line) =>
    page.evaluate((line) => globalThis.sliccLinkReceive(line), line).catch(() => {})
  );
  await page.within(60000, () =>
    document
      .querySelector('slicc-app')
      .model.network.status()
      .links?.devices.some((d) => d.state === 'connected')
  );
  const reached = await shell(
    page,
    `for i in 1 2 3 4 5 6 7 8 9 10; do curl -s --noproxy '*' http://ref-node.slicc.internal:${open.port}/open && break; sleep 1; done`,
    'cdp-open'
  );
  assert.deepEqual(reached, { code: '0', out: 'open /open' }, said.join('\n'));
  const probes = said.filter((line) => HOST_CDP.some((port) => line.includes(`:${port}`)));
  assert.deepEqual(probes, [], said.join('\n'));
  for (const { port, hits } of [...debug, decoy]) {
    const refused = await shell(
      page,
      `curl -s --noproxy '*' http://ref-node.slicc.internal:${port}/json/version`,
      `cdp-${port}`
    );
    assert.notEqual(refused.code, '0', `${port} answered: ${refused.out}`);
    assert.deepEqual(hits, [], `${port} saw a connection: ${refused.out}\n${said.join('\n')}`);
  }
  assert.deepEqual(open.hits, ['open']);
});

test('the real slicc CLI: ssh into it with its pinned host key, and as the exit, automatic for a local CLI, it resolves names from its hosts file, or refuses them under its policy', {
  skip: !cli,
}, async (t) => {
  const { mkdtemp, writeFile } = await import('node:fs/promises');
  const { networkInterfaces, tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const private4 = (address) => {
    const [a, b] = address.split('.').map(Number);
    return a === 10 || (a === 172 && b >= 16 && b < 32) || (a === 192 && b === 168);
  };
  const outside = Object.values(networkInterfaces())
    .flat()
    .filter((entry) => entry.family === 'IPv4' && !entry.internal);
  const lan = (outside.find((entry) => private4(entry.address)) ?? outside[0])?.address;
  assert.ok(lan, 'a non-loopback IPv4 address for the hosts-file test');
  const dir = await mkdtemp(join(tmpdir(), 'link-hosts-'));
  const hosts = join(dir, 'hosts');
  await writeFile(hosts, `# test names\n${lan} ref.link.test\n`);
  const server = createServer((request, response) => response.end(`hosts ${request.url}\n`));
  await new Promise((resolve) => server.listen(0, lan, resolve));
  t.after(() => server.close());
  const { port } = server.address();
  const page = await chrome.page(t);
  await boot(page);
  await ready(page);
  let current = null;
  await page.expose('sliccLinkSend', (message) =>
    current?.stdin.write(`${JSON.stringify(message)}\n`)
  );
  const relink = async (extra) => {
    const before = await linked(page);
    current?.kill();
    const node = attach(
      cli,
      ['--signal', 'stdio', '--name', 'ref-node', '--no-kernel', '--hosts', hosts, ...extra],
      {
        stdio: ['pipe', 'pipe', 'inherit'],
      }
    );
    t.after(() => node.kill());
    current = node;
    createInterface({ input: node.stdout }).on('line', (line) =>
      page.evaluate((line) => globalThis.sliccLinkReceive(line), line).catch(() => {})
    );
    await page.until(
      (before) =>
        document
          .querySelector('slicc-app')
          .model.network.status()
          .links?.devices.some((d) => d.state === 'connected' && !before.includes(d.id)),
      before
    );
  };
  await relink(['--runner', 'sh', '-c']);
  const devices = await page.evaluate(
    () => document.querySelector('slicc-app').model.network.status().links.devices
  );
  assert.deepEqual(devices[0].offers, ['net', 'http', 'ssh']);
  const known = await knownHosts(page, 'ref');
  assert.match(known.out, /^ref-node\.slicc\.internal,198\.18\.57\.11 ssh-ed25519 \S+$/);
  const added = await shell(page, 'pnpm add -g @ai-ecoverse/wasix-openssh@10.6.0-5', 'ssh-add');
  assert.equal(added.code, '0', added.out);
  const ssh = await shell(
    page,
    "ssh -o StrictHostKeyChecking=yes -o BatchMode=yes ref-node.slicc.internal 'echo ssh $((6 * 7))'",
    'ssh-exec'
  );
  assert.deepEqual(ssh, { code: '0', out: 'ssh 42' });
  if (!private4(lan)) {
    t.skip(`hosts file: no private IPv4 on this runner (${lan}), see slicc-bios#443`);
    return;
  }

  const exitToConnected = () =>
    page.evaluate(() => {
      const network = document.querySelector('slicc-app').model.network;
      const device = network.status().links.devices.find((d) => d.state === 'connected');
      return network.setExit({ kind: 'link', id: device.id });
    });
  const automatic = await shell(
    page,
    `curl -s --noproxy '*' --max-time 10 http://ref.link.test:${port}/automatic`,
    'hosts-automatic'
  );
  assert.deepEqual(automatic, { code: '0', out: 'hosts /automatic' });
  await page.evaluate(() => {
    const { notices } = document.querySelector('slicc-app').model;
    for (const notice of notices.list()) notices.dismiss(notice.id);
  });
  await shoot(page, 'network-linked-slicc', { show: 'network' });
  await shoot(page, 'network-whole-web', {
    show: 'network',
    before: () => {
      const summaries = [];
      const walk = (root) => {
        for (const element of root.querySelectorAll('details')) {
          const summary = element.querySelector('summary')?.textContent ?? '';
          summaries.push(summary.trim());
          if (/Other ways to reach every site/.test(summary)) return element;
        }
        for (const element of root.querySelectorAll('*')) {
          const inner = element.shadowRoot && walk(element.shadowRoot);
          if (inner) return inner;
        }
        return null;
      };
      const details = walk(document);
      if (!details)
        throw new Error(
          `Network shows no "Other ways to reach every site" details; summaries: ${JSON.stringify(summaries)}`
        );
      details.open = true;
      details.scrollIntoView({ block: 'start' });
    },
  });
  await page.evaluate(() => document.querySelector('slicc-app').show('terminal'));
  const shown = await page.evaluate(() => {
    const status = document.querySelector('slicc-app').model.network.status();
    return [status.exit, status.links.devices[0].id];
  });
  assert.deepEqual(shown[0], { kind: 'link', id: shown[1] });
  await page.evaluate(() => document.querySelector('slicc-app').model.network.setExit(null));
  const direct = await shell(
    page,
    `curl -s --noproxy '*' --max-time 10 http://ref.link.test:${port}/direct`,
    'hosts-direct'
  );
  assert.notEqual(direct.code, '0');
  assert.equal(
    await page.evaluate(
      () => document.querySelector('slicc-app').model.network.status().exit ?? null
    ),
    null
  );
  await exitToConnected();
  const named = await shell(
    page,
    `curl -s --noproxy '*' --max-time 10 http://ref.link.test:${port}/named`,
    'hosts-named'
  );
  assert.deepEqual(named, { code: '0', out: 'hosts /named' });
  await relink(['--deny', `${lan}/32`]);
  await page.until(
    () =>
      document
        .querySelector('slicc-app')
        .model.network.status()
        .links.devices.filter((d) => d.state === 'connected').length === 1
  );
  await exitToConnected();
  const denied = await shell(
    page,
    `curl -s --noproxy '*' --max-time 10 http://ref.link.test:${port}/named`,
    'hosts-denied'
  );
  assert.notEqual(denied.code, '0');
  await page.evaluate(() => document.querySelector('slicc-app').model.network.setExit(null));
});

test('the real slicc CLI carries <port>.kernel.localhost into the page, and the page refuses the CDP facade', {
  skip: !cli,
}, async (t) => {
  const page = await chrome.page(t);
  await boot(page);
  await installHttptest(page);
  await page.reload();
  await ready(page);
  await run(page, 'httptest 8400 &');
  await page.until(() => document.querySelector('slicc-app') && true);
  const probe = createServer();
  await new Promise((resolve) => probe.listen(0, '127.0.0.1', resolve));
  const kernelPort = probe.address().port;
  await new Promise((resolve) => probe.close(resolve));
  const node = attach(
    cli,
    ['--signal', 'stdio', '--name', 'ref-node', '--kernel-port', String(kernelPort)],
    {
      stdio: ['pipe', 'pipe', 'inherit'],
    }
  );
  t.after(() => node.kill());
  await page.expose('sliccLinkSend', (message) => node.stdin.write(`${JSON.stringify(message)}\n`));
  createInterface({ input: node.stdout }).on('line', (line) =>
    page.evaluate((line) => globalThis.sliccLinkReceive(line), line).catch(() => {})
  );
  await page.until(() =>
    document
      .querySelector('slicc-app')
      .model.network.status()
      .links?.devices.some((d) => d.state === 'connected')
  );
  let served;
  for (let i = 0; i < 40; i += 1) {
    served = await kernelGet(kernelPort, '8400.kernel.localhost', '/x.js').catch((error) => [
      0,
      error.message,
    ]);
    if (served[0] === 200) break;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  assert.equal(served[0], 200, served[1]);
  assert.match(served[1], /hello from the kernel/);
  const echoed = await kernelGet(kernelPort, '8400.kernel.localhost', '/echo', 'POST', 'posted');
  assert.deepEqual(echoed, [200, 'posted']);
  const nothing = await kernelGet(kernelPort, '8401.kernel.localhost', '/');
  assert.equal(nothing[0], 502);
  const facade = await kernelGet(kernelPort, '9222.kernel.localhost', '/json/version');
  assert.notEqual(facade[0], 200);
});
