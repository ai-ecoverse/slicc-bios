import assert from 'node:assert/strict';
import { STRICT } from '../../src/seed/kernel-worker-policy.js';

const FOLDER = '/opt/user/node_modules/reach';
const PROBE = `const reach = () =>
  import(ORIGIN + '/os/semver.js').then(() => 'loads', () => 'refused');
`;
const FILES = {
  'main.mjs': `${PROBE}export default async function main(ctx) {
  await ctx.write(1, await reach());
  return 0;
}
`,
  'driver.mjs': `${PROBE}const missing = (path) => Object.assign(new Error(path), { code: 'ENOENT' });
const readonly = () => Promise.reject(Object.assign(new Error('read-only'), { code: 'EROFS' }));
export default async () => {
  const note = new TextEncoder().encode(await reach());
  const handlers = {
    async getattr(path) {
      if (path === '/') return { kind: 'directory', size: 0, mtime: 0, mode: 0o555 };
      if (path === '/note') return { kind: 'file', size: note.length, mtime: 0, mode: 0o444 };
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
  return { handlers, capabilities: { readonly: true } };
};
`,
  'package.json': JSON.stringify({
    name: 'reach',
    version: '1.0.0',
    slicc: {
      commands: { reach: { abi: 'js', module: 'main.mjs' } },
      filesystems: { reachfs: { module: 'driver.mjs' } },
    },
  }),
};

export const noteWorkers = (page) =>
  page.init(() => {
    globalThis.sliccKernelDebug = true;
    globalThis.startedWorkers = [];
    performance.setResourceTimingBufferSize(10000);
    const key = 'slicc-test-worker-policies';
    globalThis.workerPolicies = () => JSON.parse(sessionStorage.getItem(key) ?? '[]');
    const { info } = console;
    console.info = (...args) => {
      const [, policy] = /^kernel workers: content policy ([a-z ]+),/.exec(args[0]) ?? [];
      if (policy)
        sessionStorage.setItem(key, JSON.stringify([...globalThis.workerPolicies(), policy]));
      info.apply(console, args);
    };
    globalThis.Worker = class extends globalThis.Worker {
      constructor(url, options) {
        super(url, options);
        globalThis.startedWorkers.push(String(url));
      }
    };
  });

const SENT = 'the service worker sends it and the kernel asks for it';

export async function startsPrograms(page, when, reason = null) {
  await page.until(() => typeof globalThis.sliccKernelClient === 'function');
  const seen = await page.evaluate(async () => {
    const client = await globalThis.sliccKernelClient();
    const { status, stdout, stderr } = await client.run(['bash', '-c', 'echo started']);
    await client.close();
    const kernels = globalThis.startedWorkers
      .filter((url) => url.includes('/slicc-kernel/dist/kernel-worker.js'))
      .map((url) => new URL(url).search);
    const { policy, reason, asked, waited } = globalThis.sliccWorkerPolicy;
    const scripts = performance
      .getEntriesByType('resource')
      .filter(({ name }) => /\/slicc-kernel\/dist\/[a-z]+-worker\.js/.test(name))
      .map(({ name, initiatorType, startTime, duration }) => {
        const { pathname, search } = new URL(name);
        const file = `${pathname.split('/').at(-1)}${search}`;
        return `${file} (${initiatorType}) at ${Math.round(startTime)} for ${Math.round(duration)} ms`;
      });
    const times = `asked ${asked} ms, waited ${waited} ms; ${scripts.join(', ')}`;
    const said = { policy, reason, kernels: [...new Set(kernels)] };
    return { times, ran: { status, stdout, stderr }, said };
  });
  console.log(`worker policy, ${when}: ${seen.said.policy}, ${seen.times}`);
  assert.deepEqual(seen.ran, { status: 0, stdout: 'started\n', stderr: '' }, when);
  assert.deepEqual(
    seen.said,
    reason
      ? { policy: 'as before', reason, kernels: [''] }
      : { policy: 'strict', reason: SENT, kernels: [STRICT] },
    when
  );
}

export async function reaches(page) {
  await page.evaluate(
    async (folder, files) => {
      const client = await globalThis.sliccKernelClient();
      await client.fs.mkdir(folder);
      for (const [name, text] of Object.entries(files))
        await client.fs.writeFile(
          `${folder}/${name}`,
          text.replaceAll('ORIGIN', JSON.stringify(location.origin))
        );
      await client.fs.mkdir('/tmp/reach');
      globalThis.reachClient = client;
    },
    FOLDER,
    FILES
  );
  await page.within(
    30000,
    async () => (await globalThis.reachClient.run(['reach'])).status !== 127
  );
  return page.evaluate(async () => {
    const { reachClient } = globalThis;
    const read = async (...argv) => {
      const { status, stdout, stderr } = await reachClient.run(argv, { cwd: '/' });
      return `${status} ${stdout}${stderr}`.trim();
    };
    const program = await read('reach');
    await reachClient.mount({ type: 'reachfs', source: 'none', target: '/tmp/reach' });
    const driver = await read('cat', '/tmp/reach/note');
    await reachClient.umount('/tmp/reach');
    return { program, driver };
  });
}
