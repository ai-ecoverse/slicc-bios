import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { after } from 'node:test';
import { ready, run } from './bios.mjs';
import { launch } from './chrome.mjs';
import { startTailnet, tailnetWanted } from './tailnet.mjs';

const dist = process.env.TAILSCALE_DIST;

export const usable = dist && existsSync(`${dist}/main.wasm`);

export const online = tailnetWanted;

export const chrome =
  usable || online
    ? await launch({
        roots: [...(usable ? [['/tailscale-dist/', dist]] : []), ['/', 'src/']],
        timeout: 300000,
      })
    : null;

after(() => chrome?.close());

export const curled = async (page, url, name, command = `curl -s -o /home/${name}.txt ${url}`) => {
  await run(page, `${command}; echo $? > /home/${name}.done`);
  await page.until(async (name) => {
    const home = await (await navigator.storage.getDirectory()).getDirectoryHandle('home');
    return home.getFileHandle(`${name}.done`).then(
      async (handle) => (await handle.getFile()).size > 0,
      () => false
    );
  }, name);
  return page.evaluate(async (name) => {
    const home = await (await navigator.storage.getDirectory()).getDirectoryHandle('home');
    const read = async (file) => (await (await home.getFileHandle(file)).getFile()).text();
    const body = await read(`${name}.txt`).catch(() => '');
    return { code: (await read(`${name}.done`)).trim(), body: body.trim() };
  }, name);
};

export const authKey = process.env.TS_AUTHKEY;

export const shots = process.env.TS_SHOTS;

const model = () => document.querySelector('slicc-app').model.network.status().tailnet;

export async function joinLocal(t, extra = {}, served = {}) {
  const tailnet = await startTailnet();
  t.after(() => tailnet.close());
  const page = await chrome.page(t);
  for (const [path, body] of Object.entries(served)) chrome.overrides.set(path, body);
  await page.init(
    `() => { globalThis.sliccTailscaleDebug = true; globalThis.sliccTailscaleAuthKey = ${JSON.stringify(tailnet.key)}; }`
  );
  await page.goto('/');
  await ready(page);
  await page.evaluate(
    async (controlURL, dev, extra) => {
      if (dev) {
        const root = await navigator.storage.getDirectory();
        const opt = await root.getDirectoryHandle('opt', { create: true });
        const dir = await opt.getDirectoryHandle('tailscale-dev', { create: true });
        for (const name of ['main.wasm', 'wasm_exec.js']) {
          const body = await (await fetch(`/tailscale-dist/${name}`)).arrayBuffer();
          const writable = await (await dir.getFileHandle(name, { create: true })).createWritable();
          await writable.write(body);
          await writable.close();
        }
      }
      await new Promise((resolve, reject) => {
        const open = indexedDB.open('slicc-os', 1);
        open.onupgradeneeded = () => open.result.createObjectStore('transport');
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const tx = open.result.transaction('transport', 'readwrite');
          tx.objectStore('transport').put(
            {
              enabled: true,
              controlURL,
              ephemeral: true,
              derpOverHttp: true,
              ...(dev ? { from: '/opt/tailscale-dev' } : {}),
              ...extra,
            },
            'tailscale'
          );
          tx.oncomplete = () => {
            open.result.close();
            resolve();
          };
        };
      });
    },
    tailnet.controlURL,
    usable,
    extra
  );
  await page.reload();
  await ready(page);
  await page.until(() => {
    const tailnet = document.querySelector('slicc-app').model.network.status().tailnet;
    return (
      tailnet?.state === 'failed' ||
      (tailnet?.state === 'running' && tailnet.node?.addresses?.length)
    );
  });
  const running = await page.evaluate(model);
  console.log(
    JSON.stringify({
      node: running.node,
      exitNodes: running.exitNodes,
      shieldsUp: running.shieldsUp,
    })
  );
  assert.equal(running.state, 'running', running.detail);
  assert.equal(running.shieldsUp, true);
  assert.equal(await page.evaluate(() => 'sliccTailscaleAuthKey' in globalThis), false);
  return { tailnet, page, running };
}

export const WS_SCRIPT = [
  'exec 3<>/dev/tcp/127.0.0.1/3128',
  `printf "GET http://$1/$2 HTTP/1.1\\r\\nHost: $1\\r\\nConnection: Upgrade\\r\\nUpgrade: websocket\\r\\nSec-WebSocket-Version: 13\\r\\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\\r\\nSec-WebSocket-Protocol: echo\\r\\n$3\\r\\n" >&3`,
  'sleep 1',
  'printf "$4" >&3',
  'sleep 1',
  'printf "$5" >&3',
  'timeout "$6" cat <&3 | od -An -tx1 -v | tr -d " \\n"',
].join('\n');
