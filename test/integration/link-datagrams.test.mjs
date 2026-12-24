import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { test } from 'node:test';
import { boot, ready } from './bios.mjs';
import { attach } from './cli.mjs';
import { chrome, cli, fakeNode, KEY, shell } from './link-fixture.mjs';

const NAME = '@ai-ecoverse/wasix-python';
const { range } = JSON.parse(
  readFileSync(new URL('../../src/packages/optional/catalog.json', import.meta.url), 'utf8')
)[NAME];
const PYTHON = `'${NAME}@>=${range}-0 <=${range}'`;

const UDP_SCRIPT = `import errno, socket, sys
host, port, mode, sends = sys.argv[1], int(sys.argv[2]), sys.argv[3], int(sys.argv[4])
s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
s.settimeout(15 / sends)
try:
    if mode == 'connected':
        s.connect((host, port))
    for n in range(1, sends + 1):
        ping = b'ping' if n == 1 else b'ping %d' % n
        try:
            if mode == 'connected':
                s.send(ping)
                print('got', s.recv(2048).decode())
            else:
                s.sendto(ping, (host, port))
                data, addr = s.recvfrom(2048)
                print('got', data.decode(), 'from', addr[0], addr[1])
            break
        except TimeoutError:
            if n == sends:
                raise
except OSError as e:
    print('error', errno.errorcode.get(e.errno), type(e).__name__)
`;

async function withUdpScript(page) {
  await page.evaluate(async (script) => {
    const home = await (await navigator.storage.getDirectory()).getDirectoryHandle('home');
    const writable = await (await home.getFileHandle('udp.py', { create: true })).createWritable();
    await writable.write(script);
    await writable.close();
  }, UDP_SCRIPT);
  const added = await shell(page, `pnpm add -g ${PYTHON}`, 'udp-python', 600000);
  assert.equal(added.code, '0', added.out);
}

test('a linked node with cap udp carries a kernel program datagram as the automatic exit: the echo comes back, and its refusal fails a connected socket', async (t) => {
  const page = await chrome.page(t);
  await boot(page);
  await ready(page);
  await withUdpScript(page);
  await page.evaluate(fakeNode, KEY);
  await page.until(() =>
    document
      .querySelector('slicc-app')
      .model.network.status()
      .links?.devices.some((d) => d.state === 'connected')
  );
  const echoed = await shell(page, 'python3 /home/udp.py far.example 53 sendto 1', 'udp-fake-echo');
  assert.deepEqual(echoed, { code: '0', out: 'got ping from 203.0.113.7 53' });
  const refused = await shell(
    page,
    'python3 /home/udp.py 203.0.113.66 53 connected 1',
    'udp-fake-refused'
  );
  assert.deepEqual(refused, { code: '0', out: 'error EACCES PermissionError' });
  const log = await page.evaluate(() =>
    globalThis.fakeNodeLog.filter((m) => m.kind === 'udp' || m.udp)
  );
  assert.deepEqual(log, [
    { kind: 'udp', family: 4 },
    { udp: '203.0.113.7', port: 53 },
    { kind: 'udp', family: 4 },
    { udp: '203.0.113.66', port: 53 },
  ]);
});

test('the real slicc CLI carries a kernel program datagram over the link: an echo from its loopback, and EACCES under --deny on a connected socket', {
  skip: !cli,
}, async (t) => {
  const { createSocket } = await import('node:dgram');
  const echo = createSocket('udp4');
  const heard = [];
  echo.on('message', (message, from) => {
    heard.push(String(message));
    echo.send(Buffer.concat([Buffer.from('echo '), message]), from.port, from.address);
  });
  const echoed = ({ code, out }) => {
    t.diagnostic(`the echo heard ${JSON.stringify(heard.splice(0))}, the client said ${out}`);
    return { code, out: out.replace(/^(got echo ping) [2-7]\b/, '$1') };
  };
  await new Promise((resolve) => echo.bind(0, '127.0.0.1', resolve));
  t.after(() => echo.close());
  const { port } = echo.address();
  const page = await chrome.page(t);
  await boot(page);
  await ready(page);
  const node = attach(
    cli,
    ['--signal', 'stdio', '--name', 'ref-node', '--no-kernel', '--deny', '203.0.113.0/24'],
    { stdio: ['pipe', 'pipe', 'inherit'] }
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
  await withUdpScript(page);
  const unconnected = await shell(
    page,
    `python3 /home/udp.py ref-node.slicc.internal ${port} sendto 7`,
    'udp-cli-echo'
  );
  assert.deepEqual(echoed(unconnected), {
    code: '0',
    out: `got echo ping from 198.18.57.11 ${port}`,
  });
  const connected = await shell(
    page,
    `python3 /home/udp.py 198.18.57.11 ${port} connected 7`,
    'udp-cli-connected'
  );
  assert.deepEqual(echoed(connected), { code: '0', out: 'got echo ping' });
  const denied = await shell(
    page,
    'python3 /home/udp.py 203.0.113.5 53 connected 7',
    'udp-cli-denied'
  );
  assert.deepEqual(denied, { code: '0', out: 'error EACCES PermissionError' });
});
