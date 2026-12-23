import assert from 'node:assert/strict';
import { after } from 'node:test';
import { run } from './bios.mjs';
import { devtools as boundPort, debuggerUrl, launch } from './chrome.mjs';

export const chrome = await launch({
  args: ['--remote-allow-origins=*', '--host-resolver-rules=MAP *.frame.test 127.0.0.1'],
});
const { port } = await boundPort(chrome);
export const browser = await debuggerUrl(port);
after(() => chrome.close());

export const cli = 'playwright-cli --runtime devtools';

export const elsewhere = (path) => {
  const at = new URL(path, chrome.url);
  at.hostname = 'localhost';
  return at.href;
};
export const define = (url) => `Object.defineProperty(globalThis, 'crestDevTools', {
  configurable: true,
  value: Object.freeze({ webSocketDebuggerUrl: ${JSON.stringify(url)} }),
});`;

export async function opfsFile(page, path) {
  const data = await page.evaluate(async (path) => {
    let dir = await navigator.storage.getDirectory();
    const names = path.split('/').filter(Boolean);
    const name = names.pop();
    for (const part of names) dir = await dir.getDirectoryHandle(part);
    const bytes = new Uint8Array(
      await (await (await dir.getFileHandle(name)).getFile()).arrayBuffer()
    );
    let text = '';
    for (let i = 0; i < bytes.length; i += 0x8000)
      text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(text);
  }, path);
  return Buffer.from(data, 'base64');
}

export async function shell(page, name, command, ms) {
  const file = `/tmp/${name}`;
  await run(page, `{ ${command}; } > ${file} 2>&1; echo $? > ${file}.exit`);
  const code = await page.within(
    ms,
    async (name) => {
      const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle('tmp');
      return (await (await (await dir.getFileHandle(`${name}.exit`)).getFile()).text()).trim();
    },
    name
  );
  return { code: Number(code), out: (await opfsFile(page, file)).toString().trim() };
}

export async function paintInFront(page, { index, shot, refused, file }) {
  assert.match(refused, /slicc: refused: .*tab-select <index> --foreground and retry/, refused);
  await assert.rejects(opfsFile(page, file), /not found|could not be found/i);
  const retry = await shell(
    page,
    'paint-retry',
    `${cli} tab-select ${index} --foreground && ${shot}`,
    18000
  );
  assert.equal(retry.code, 0, retry.out);
}
