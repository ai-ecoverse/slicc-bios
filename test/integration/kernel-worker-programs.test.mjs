import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { boot } from './bios.mjs';
import { launch } from './chrome.mjs';

const chrome = await launch({ tools: false });
after(() => chrome.close());

const FOLDER = '/opt/user/node_modules/memo';
const WORKER = '/node_modules/@ai-ecoverse/slicc-kernel/dist/process-worker.js';
const FILES = {
  'main.mjs': `import { suffix } from 'data:text/javascript,export const suffix = "!"';
export default async function main(ctx) {
  const [word, status] = ctx.argv.slice(1);
  const shout = new Function('text', 'return text.toUpperCase()');
  await WebAssembly.compile(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0]));
  await ctx.write(1, shout(word) + suffix);
  return Number(status);
}
`,
  'driver.mjs': `const note = new TextEncoder().encode('from the driver');
const missing = (path) => Object.assign(new Error(path), { code: 'ENOENT' });
const readonly = () => Promise.reject(Object.assign(new Error('read-only'), { code: 'EROFS' }));
const file = { kind: 'file', size: note.length, mtime: 0, mode: 0o444 };
const handlers = {
  async getattr(path) {
    if (path === '/') return { kind: 'directory', size: 0, mtime: 0, mode: 0o555 };
    if (path === '/note') return file;
    throw missing(path);
  },
  readdir: async () => [{ name: 'note', kind: 'file' }],
  open: async (path) => (path === '/note' ? 1 : Promise.reject(missing(path))),
  read: async (_, offset, size) => note.slice(offset, offset + size),
  release: async () => {},
  write: readonly,
  mkdir: readonly,
  rmdir: readonly,
  unlink: readonly,
  rename: readonly,
};
export default () => ({ handlers, capabilities: { readonly: true } });
`,
  'package.json': JSON.stringify({
    name: 'memo',
    version: '1.0.0',
    slicc: {
      commands: { memo: { abi: 'js', module: 'main.mjs' } },
      filesystems: { memofs: { module: 'driver.mjs' } },
    },
  }),
};

test('a JS program, a WASI program and a package’s file system driver each start and end normally in seven', async (t) => {
  const page = await chrome.page(t);
  await page.init(() => {
    globalThis.sliccKernelDebug = true;
  });
  await boot(page);
  await page.until(() => typeof globalThis.sliccKernelClient === 'function');
  await page.evaluate(
    async (folder, files) => {
      globalThis.memoClient = await globalThis.sliccKernelClient();
      await globalThis.memoClient.fs.mkdir(folder);
      for (const [name, text] of Object.entries(files))
        await globalThis.memoClient.fs.writeFile(`${folder}/${name}`, text);
    },
    FOLDER,
    FILES
  );
  await page.within(
    30000,
    async () => (await globalThis.memoClient.run(['memo', 'ready', '0'])).status !== 127
  );
  const run = (...argv) =>
    page.evaluate(async (argv) => {
      const { status, stdout, stderr } = await globalThis.memoClient.run(argv, { cwd: '/' });
      return { status, stdout: stdout.trim(), stderr };
    }, argv);

  assert.deepEqual(await run('memo', 'done', '0'), { status: 0, stdout: 'DONE!', stderr: '' });
  assert.deepEqual(await run('memo', 'over', '3'), { status: 3, stdout: 'OVER!', stderr: '' });
  const pnpm = await run('pnpm', '--version');
  assert.match(pnpm.stdout, /^\d+\.\d+\.\d+/, JSON.stringify(pnpm));
  assert.equal(pnpm.status, 0, JSON.stringify(pnpm));

  const mounts = await page.evaluate(async () => {
    const target = '/tmp/memo';
    const { memoClient } = globalThis;
    const listed = async () =>
      (await memoClient.mounts()).filter((mount) => mount.target === target).length;
    await memoClient.fs.mkdir(target);
    await memoClient.mount({ type: 'memofs', source: 'none', target });
    const during = await listed();
    const { status, stdout, stderr } = await memoClient.run(['cat', `${target}/note`]);
    await memoClient.umount(target);
    return { during, status, stdout, stderr, after: await listed() };
  });
  assert.deepEqual(mounts, {
    during: 1,
    status: 0,
    stdout: 'from the driver',
    stderr: '',
    after: 0,
  });

  const policy = await page.evaluate(
    async (path) => (await fetch(path)).headers.get('content-security-policy'),
    WORKER
  );
  assert.match(policy, /^frame-ancestors 'self', script-src 'self' /);
  assert.deepEqual(page.errors, []);
});
