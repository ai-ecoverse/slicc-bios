import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { attach, cliEnv } from './cli.mjs';

const signalPeers = new WeakMap();

export const CLI_OVERRIDE = process.env.SLICC_CLI;
export const CLI =
  CLI_OVERRIDE ?? fileURLToPath(new URL('../../node_modules/.bin/slicc', import.meta.url));

export async function linkNode(
  t,
  page,
  cdpPort,
  name = 'guard-fixture',
  { seven = false, origins = [], launch } = {}
) {
  const home = await mkdtemp(join(tmpdir(), 'linked-node-home-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const env = {
    ...cliEnv(),
    HOME: home,
    XDG_CONFIG_HOME: join(home, 'config'),
    SLICC_CDP_PORTS: '9300-9309',
    ...launch?.environment(cdpPort),
  };
  delete env.SLICC_CDP_URL;
  const node = attach(
    CLI,
    [
      '--signal',
      'stdio',
      '--name',
      name,
      '--no-kernel',
      seven ? '--cdp' : '--cdp-extra',
      `http://127.0.0.1:${cdpPort}`,
      ...origins.flatMap((origin) => ['--origin', origin]),
    ],
    { stdio: ['pipe', 'pipe', 'inherit'], env }
  );
  t.after(() => node.kill());
  if (launch) return boundNode(page, node, name);
  await page.expose('sliccLinkSend', (message) => node.stdin.write(`${JSON.stringify(message)}\n`));
  createInterface({ input: node.stdout }).on('line', (line) =>
    page.evaluate((line) => globalThis.sliccLinkReceive(line), line).catch(() => {})
  );
  await page.within(120000, () => (globalThis.sliccLinkedBrowsers?.() ?? []).length > 0);
  return page.evaluate(() => globalThis.sliccLinkedBrowsers().map(({ runtime }) => runtime));
}

async function boundNode(page, node, name) {
  let peers = signalPeers.get(page);
  if (!peers) {
    peers = new Map();
    signalPeers.set(page, peers);
    await page.expose('sliccLinkSend', (message) =>
      peers.get(message.nonce)?.stdin.write(`${JSON.stringify(message)}\n`)
    );
  }
  createInterface({ input: node.stdout }).on('line', (line) => {
    const { t, nonce } = JSON.parse(line);
    if (t === 'hello') peers.set(nonce, node);
    void page.evaluate((line) => globalThis.sliccLinkReceive(line), line).catch(() => {});
  });
  node.once('exit', () => {
    for (const [nonce, peer] of peers) if (peer === node) peers.delete(nonce);
  });
  return page.within(
    120000,
    (name) => {
      const matches = (globalThis.sliccLinkedBrowsers?.() ?? [])
        .map(({ runtime }) => runtime)
        .filter((runtime) => runtime.startsWith(`${name}/`));
      return matches.length === 1 && matches;
    },
    name
  );
}
