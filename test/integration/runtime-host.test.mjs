import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { download } from '../../node_modules/@ai-ecoverse/slicc-shared-web/harness/cdn.mjs';
import { type } from '../../node_modules/@ai-ecoverse/slicc-shared-web/harness/server.mjs';
import { boot } from './bios.mjs';
import {
  debug,
  installFiles,
  missingText,
  NEEDS_TARBALL,
  PROGRAMS,
  patchedKernel,
  place,
  removeFiles,
  sh,
} from './boxes.mjs';
import { launch } from './chrome.mjs';
import { REMOTES } from './fake-npm.mjs';

const chrome = await launch({ tools: false, intercept: [] });
after(() => chrome.close());

const GUEST = ['http://guest.test/', 'https://guest.test/'];
chrome.cdp.on(async ({ method, params }) => {
  if (method !== 'Fetch.requestPaused') return;
  const { requestId, request } = params;
  const ours = GUEST.some((site) => request.url.startsWith(site));
  const body = ours
    ? Buffer.from(`hello ${new URL(request.url).pathname}`)
    : await download(request.url).catch(() => null);
  if (body === null)
    return chrome.cdp
      .send('Fetch.failRequest', { requestId, errorReason: 'Failed' })
      .catch(() => {});
  await chrome.cdp
    .send('Fetch.fulfillRequest', {
      requestId,
      responseCode: 200,
      responseHeaders: [
        { name: 'access-control-allow-origin', value: '*' },
        { name: 'content-type', value: ours ? 'text/plain' : type(new URL(request.url).pathname) },
        { name: 'content-length', value: String(body.length) },
      ],
      body: body.toString('base64'),
    })
    .catch(() => {});
});
await chrome.cdp.send('Fetch.enable', {
  patterns: [...REMOTES, ...GUEST].map((remote) => ({ urlPattern: `${remote}*` })),
});

const TOP = '/opt/slicc/runtimes/node_modules/@test';
const RULE = {
  magic: '7f454c460201010000000000000000000200b700',
  mask: 'ffffffffffffff000000000000000000feffffff',
  offset: 0,
  command: 'fake-binfmt',
  preserveArgv0: true,
};

const manifest = (version) => ({
  name: '@test/fake-runtime',
  version,
  type: 'module',
  dependencies: { '@test/fake-dep': '1.0.0' },
  slicc: {
    commands: {
      'fake-run': { abi: 'js', module: 'launcher.mjs' },
      'fake-binfmt': { abi: 'js', module: 'launcher.mjs', args: ['--binfmt'] },
    },
    binfmt: { 'elf-aarch64': RULE },
    runtime: {
      id: 'fake',
      label: 'Fake',
      page: './page/index.mjs',
      facade: { name: 'linux', port: 7401 },
    },
  },
});

const LAUNCHER = `
export default async function main(ctx) {
  const port = Number(/:(\\d+)$/.exec(ctx.env.SLICC_LINUX_URL ?? '')?.[1]);
  const conn = await ctx.net.connect({ host: '127.0.0.1', port });
  const writer = conn.writable.getWriter();
  await writer.write(new TextEncoder().encode(JSON.stringify(ctx.argv.slice(1)) + '\\n'));
  const reader = conn.readable.getReader();
  let text = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    text += new TextDecoder().decode(value);
  }
  await ctx.write(1, text + '\\n');
  return text ? 0 : 1;
}
`;

const PAGE = (version) => `
import { greeting } from '@test/fake-dep';
export async function activate(host) {
  const seen = { version: ${JSON.stringify(version)}, stopped: false, greeting };
  globalThis.fakeRuntime = seen;
  seen.files = host.files('@test/fake-runtime', 'data/blob.bin').href;
  seen.folder = host.files('@test/fake-runtime', 'data/').pathname;
  seen.escape = (() => {
    try {
      return host.files('@a/../../../../../os', 'os.js').href;
    } catch (error) {
      return error.message;
    }
  })();
  globalThis.fakeGuestGet = async (path) => {
    const conn = await host.network.dial('guest.test', 80);
    const writer = conn.writable.getWriter();
    await writer.write(
      new TextEncoder().encode(\`GET \${path} HTTP/1.1\\r\\nHost: guest.test\\r\\nConnection: close\\r\\n\\r\\n\`)
    );
    writer.releaseLock();
    const reader = conn.readable.getReader();
    let text = '';
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      text += new TextDecoder().decode(value);
    }
    conn.close();
    return text;
  };
  seen.runtimes = await host.runtimes();
  seen.refused = await host.serveFacade('windows', () => null).then(
    () => 'served',
    (error) => error.message
  );
  seen.kernel = typeof (await host.kernel()).run;
  await host.serveFacade('linux', (stamp) => {
    let got = '';
    const conn = { onmessage: null, onclose: null, close() {} };
    conn.send = (bytes) => {
      got += new TextDecoder().decode(bytes);
      if (!got.endsWith('\\n')) return;
      const reply = { version: seen.version, pid: stamp.pid, argv: JSON.parse(got) };
      conn.onmessage(new TextEncoder().encode(JSON.stringify(reply)));
      conn.onclose();
    };
    return conn;
  });
  seen.ready = true;
  return {
    stop() {
      seen.stopped = true;
    },
  };
}
`;

const GLUE = `var Module = { ready: 'classic' };
if (typeof module !== 'undefined') module.exports = Module;
if (typeof importScripts === 'function') self.postMessage(Module.ready);
`;

const USER = `
export async function activate(host) {
  const seen = { before: 'waiting' };
  globalThis.userRuntime = seen;
  const other = await host.module('@test/fake-runtime');
  seen.other = typeof other.activate;
  seen.greeting = globalThis.fakeRuntime?.greeting ?? null;
  seen.missing = await host.module('@test/none').then(
    () => 'found',
    (error) => error.message
  );
  seen.self = await host.module('@test/user-runtime').then(
    () => 'found',
    (error) => error.message
  );
  return {};
}
`;

const OLD = `
export async function activate() {
  globalThis.oldRuntimeActivated = true;
  return {};
}
`;

const extras = {
  [`${TOP}/user-runtime/package.json`]: JSON.stringify({
    name: '@test/user-runtime',
    version: '1.0.0',
    slicc: { runtime: { id: 'user', page: './page.mjs', engines: { 'slicc-runtime': '^1.0.0' } } },
  }),
  [`${TOP}/user-runtime/page.mjs`]: USER,
  [`${TOP}/old-runtime/package.json`]: JSON.stringify({
    name: '@test/old-runtime',
    version: '1.0.0',
    slicc: { runtime: { id: 'old', page: './page.mjs', engines: { 'slicc-runtime': '^2.0.0' } } },
  }),
  [`${TOP}/old-runtime/page.mjs`]: OLD,
};

const DEP = {
  'package.json': JSON.stringify({ name: '@test/fake-dep', version: '1.0.0', main: 'index.js' }),
  'index.js': "export const greeting = 'hello from a dependency';\n",
};

async function install(page, version, more = {}) {
  await installFiles(page, {
    ...more,
    [`${TOP}/fake-runtime/package.json`]: JSON.stringify(manifest(version)),
    [`${TOP}/fake-runtime/launcher.mjs`]: LAUNCHER,
    [`${TOP}/fake-runtime/page/index.mjs`]: PAGE(version),
    [`${TOP}/fake-runtime/data/blob.bin`]: '0123456789',
    [`${TOP}/fake-runtime/data/glue.js`]: GLUE,
    [`${TOP}/fake-dep/package.json`]: DEP['package.json'],
    [`${TOP}/fake-dep/index.js`]: DEP['index.js'],
  });
}

const settled = (page, check) =>
  page.within(
    30000,
    (check) => {
      const status = globalThis.sliccRuntimes.status();
      const now = { ...status, seen: globalThis.fakeRuntime ?? null };
      return new Function('now', `return (${check})(now)`)(now) ? now : null;
    },
    check.toString()
  );

async function seven(t) {
  const page = await chrome.page(t);
  await page.init(debug);
  await patchedKernel(chrome);
  await boot(page);
  return page;
}

test('activates an installed runtime, serves its files and its facade', async (t) => {
  const page = await seven(t);
  await install(page, '1.0.0');
  const first = await settled(
    page,
    (now) => now.active['@test/fake-runtime'] === '1.0.0' && now.seen?.ready
  );
  assert.deepEqual(first.active, { '@test/fake-runtime': '1.0.0' });
  assert.deepEqual(first.errors, {});
  const { seen } = first;
  assert.equal(seen.greeting, 'hello from a dependency');
  assert.equal(seen.kernel, 'function');
  assert.match(seen.refused, /declares no facade named windows/);
  assert.equal(seen.folder, '/opt/slicc/runtimes/node_modules/@test/fake-runtime/data/');
  assert.match(seen.escape, /isn't a package file/);
  assert.equal(
    new URL(seen.files).pathname,
    '/opt/slicc/runtimes/node_modules/@test/fake-runtime/data/blob.bin'
  );
  assert.deepEqual(
    seen.runtimes.map(({ name, version, dir, runtime }) => [name, version, dir, runtime.id]),
    [['@test/fake-runtime', '1.0.0', '/opt/slicc/runtimes/node_modules/@test/fake-runtime', 'fake']]
  );

  const served = await page.evaluate(async (url) => {
    const part = await fetch(url, { headers: { range: 'bytes=2-5' } });
    const head = await fetch(url, { method: 'HEAD' });
    const gone = await fetch(url.replace('fake-runtime', 'not-installed'));
    const glue = url.replace('blob.bin', 'glue.js');
    const classic = await new Promise((resolve) => {
      const worker = new Worker(glue);
      worker.onmessage = (event) => resolve(event.data);
      worker.onerror = (event) => resolve(`error: ${event.message}`);
    });
    return {
      glue: await (await fetch(glue)).text(),
      classic,
      part: [part.status, part.headers.get('content-range'), await part.text()],
      coep: part.headers.get('cross-origin-embedder-policy'),
      head: [head.status, head.headers.get('content-length'), head.headers.get('accept-ranges')],
      gone: gone.status,
    };
  }, seen.files);
  assert.deepEqual(served, {
    glue: GLUE,
    classic: 'classic',
    part: [206, 'bytes 2-5/10', '2345'],
    coep: 'require-corp',
    head: [200, '10', 'bytes'],
    gone: 404,
  });

  const guest = await page.evaluate(() => globalThis.fakeGuestGet('/through-the-proxy'));
  assert.match(guest, /^HTTP\/1\.1 200/, guest);
  assert.match(guest, /hello \/through-the-proxy/, guest);

  const run = await sh(page, 'fake-run one two');
  assert.equal(run.status, 0, run.stderr);
  assert.deepEqual(JSON.parse(run.stdout).argv, ['one', 'two']);
  assert.equal(JSON.parse(run.stdout).version, '1.0.0');

  await install(page, '1.1.0');
  const second = await settled(
    page,
    (now) => now.active['@test/fake-runtime'] === '1.1.0' && now.seen?.version === '1.1.0'
  );
  assert.deepEqual(second.active, { '@test/fake-runtime': '1.1.0' });
  assert.equal(second.seen.version, '1.1.0');
  const again = await sh(page, 'fake-run three');
  assert.equal(JSON.parse(again.stdout).version, '1.1.0', again.stderr);

  await removeFiles(page, TOP);
  const third = await settled(page, (now) => Object.keys(now.active).length === 0);
  assert.deepEqual(third.active, {});
  assert.equal(third.seen.stopped, true);
});

test('an installed runtime wins its binfmt rule over the stub', {
  skip: NEEDS_TARBALL,
}, async (t) => {
  const page = await seven(t);
  await install(page, '1.0.0');
  await settled(page, (now) => now.active['@test/fake-runtime'] === '1.0.0');
  await place(page, '/home/hello-aarch64', PROGRAMS['hello-aarch64'].bytes);
  await place(page, '/home/hello-x86_64', PROGRAMS['hello-x86_64'].bytes);
  await sh(page, 'chmod 755 hello-aarch64 hello-x86_64');
  const rule = await sh(page, 'cat /proc/sys/fs/binfmt_misc/elf-aarch64');
  assert.match(rule.stdout, /^package \/opt\/slicc\/runtimes\/node_modules\/@test\/fake-runtime$/m);
  const ran = await sh(page, './hello-aarch64 x y');
  assert.equal(ran.status, 0, ran.stderr);
  assert.deepEqual(JSON.parse(ran.stdout).argv, [
    '--binfmt',
    './hello-aarch64',
    './hello-aarch64',
    'x',
    'y',
  ]);
  const stub = await sh(page, './hello-x86_64');
  assert.equal(stub.status, 126);
  assert.equal(stub.stderr, missingText('./hello-x86_64', 'hello-x86_64'));
});

test('the stub names only the runtime packages that are still missing', async (t) => {
  const page = await seven(t);
  await installFiles(page, {
    '/opt/slicc/runtimes/node_modules/@ai-ecoverse/slicc-linux/package.json': JSON.stringify({
      name: '@ai-ecoverse/slicc-linux',
      version: '1.0.0',
    }),
  });
  await place(page, '/home/hello-x86_64', PROGRAMS['hello-x86_64'].bytes);
  const run = await sh(page, 'slicc-runtime-missing ./hello-x86_64');
  assert.equal(run.status, 126);
  assert.equal(
    run.stderr,
    [
      './hello-x86_64: a Linux program (ELF 64-bit x86-64, static). SLICC can run it with Debian Linux root image and x86-64 Linux (box64):',
      '  Install / Update → Optional packages → Debian Linux root image, or: pnpm add -g @ai-ecoverse/slicc-debian',
      '  Install / Update → Optional packages → x86-64 Linux (box64), or: pnpm add -g @ai-ecoverse/slicc-box64',
      '',
    ].join('\n')
  );
});

test("a runtime waits for another's module, and one for another contract doesn't start", async (t) => {
  const page = await seven(t);
  await install(page, '1.0.0', extras);
  const now = await settled(
    page,
    (now) =>
      now.active['@test/fake-runtime'] &&
      now.active['@test/user-runtime'] &&
      now.errors['@test/old-runtime']
  );
  assert.deepEqual(now.active, { '@test/fake-runtime': '1.0.0', '@test/user-runtime': '1.0.0' });
  assert.deepEqual(now.errors, {
    '@test/old-runtime': 'it needs slicc-runtime ^2.0.0, and this version of SLICC hosts 1.0.0',
  });
  const seen = await page.evaluate(() => ({
    user: globalThis.userRuntime,
    old: globalThis.oldRuntimeActivated ?? false,
  }));
  assert.deepEqual(seen, {
    user: {
      before: 'waiting',
      other: 'function',
      greeting: 'hello from a dependency',
      missing: "@test/none isn't a runtime that SLICC runs",
      self: "@test/user-runtime can't wait for itself",
    },
    old: false,
  });
});
