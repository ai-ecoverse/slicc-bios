import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { missingText, NEEDS_TARBALL, PROGRAMS, place, sh } from './boxes.mjs';
import { launch } from './chrome.mjs';
import {
  actPackage,
  catalogOf,
  pack,
  row,
  runtimeRegistry,
  runtimesStatus,
  seven,
} from './runtimes.mjs';

const chrome = await launch({ tools: false, intercept: [] });
after(() => chrome.close());

const LINUX = '@ai-ecoverse/slicc-linux';
const ENGINE = '@ai-ecoverse/wasm-unkernel';
const RULE = {
  magic: '7f454c460201010000000000000000000200b700',
  mask: 'ffffffffffffff000000000000000000feffffff',
  offset: 0,
  command: 'linux-binfmt',
  preserveArgv0: true,
};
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
  return 0;
}
`;
const PAGE = `
export async function activate(host) {
  const engine = await (await fetch(host.files('${ENGINE}', 'engine.txt'))).text();
  await host.serveFacade('linux', () => {
    let got = '';
    const conn = { onmessage: null, onclose: null, close() {} };
    conn.send = (bytes) => {
      got += new TextDecoder().decode(bytes);
      if (!got.endsWith('\\n')) return;
      conn.onmessage(new TextEncoder().encode(JSON.stringify({ engine, argv: JSON.parse(got) })));
      conn.onclose();
    };
    return conn;
  });
  return { stop() {} };
}
`;

const linux = await pack({
  'package.json': JSON.stringify({
    name: LINUX,
    version: '0.1.0',
    type: 'module',
    dependencies: { [ENGINE]: '0.0.1-1' },
    slicc: {
      commands: {
        linux: { abi: 'js', module: 'dist/linux.mjs' },
        'linux-binfmt': { abi: 'js', module: 'dist/linux.mjs', args: ['--binfmt'] },
      },
      binfmt: { 'elf-aarch64': RULE },
      runtime: {
        id: 'linux',
        label: 'Linux',
        page: './dist/page.js',
        facade: { name: 'linux', port: 7401 },
      },
    },
  }),
  'dist/linux.mjs': LAUNCHER,
  'dist/page.js': PAGE,
});
const engine = await pack({
  'package.json': JSON.stringify({
    name: ENGINE,
    version: '0.0.1-1',
    slicc: { unkernel: { abi: 4 } },
  }),
  'engine.txt': 'the fake engine',
});
await runtimeRegistry(chrome, [linux, engine]);

async function ready(t) {
  await catalogOf(chrome, [LINUX]);
  const page = await seven(chrome, t);
  await place(page, '/home/hello', PROGRAMS['hello-aarch64'].bytes);
  await sh(page, 'chmod 755 /home/hello');
  return page;
}

test('Install / Update installs a runtime into /opt/slicc/runtimes and seven runs it', {
  skip: NEEDS_TARBALL,
}, async (t) => {
  const page = await ready(t);
  const before = await sh(page, './hello a');
  assert.equal(before.status, 126);
  assert.equal(before.stderr, missingText('./hello', 'hello-aarch64'));
  assert.equal((await row(page, 'linux')).state, 'available');

  assert.equal(await actPackage(page, 'linux', 'install'), 'ok');
  const installed = await row(page, 'linux');
  assert.equal(installed.state, 'installed');
  assert.deepEqual(installed.installs, [
    { version: '0.1.0', where: '/opt/slicc/runtimes', manager: 'panel' },
  ]);
  assert.deepEqual((await runtimesStatus(page)).active, { [LINUX]: '0.1.0' });
  const listed = await sh(
    page,
    'cat /opt/slicc/runtimes/package.json; ls /opt/slicc/runtimes/node_modules/@ai-ecoverse'
  );
  assert.match(listed.stdout, /"@ai-ecoverse\/slicc-linux": "0\.1\.0"/);
  assert.match(listed.stdout, /wasm-unkernel/);
  const ran = await sh(page, './hello a b');
  assert.equal(ran.status, 0, ran.stderr);
  assert.deepEqual(JSON.parse(ran.stdout), {
    engine: 'the fake engine',
    argv: ['--binfmt', './hello', './hello', 'a', 'b'],
  });
  const cone = await sh(page, 'echo hi > /opt/slicc/runtimes/x 2>&1; echo $?');
  assert.notEqual(cone.stdout.trim(), '0');

  assert.equal(await actPackage(page, 'linux', 'remove'), 'ok');
  assert.deepEqual((await runtimesStatus(page)).active, {});
  const after = await sh(page, './hello');
  assert.equal(after.status, 126);
  assert.equal(after.stderr, missingText('./hello', 'hello-aarch64'));
});

test('a runtime added with pnpm add -g moves into /opt/slicc/runtimes', {
  skip: NEEDS_TARBALL,
}, async (t) => {
  const page = await ready(t);
  const added = await sh(page, `pnpm add -g ${LINUX}@0.1.0`, '/root');
  assert.equal(added.status, 0, added.stderr);
  const moved = await page.within(300000, () => {
    const status = globalThis.sliccRuntimes.status();
    return status.active['@ai-ecoverse/slicc-linux'] ? status : null;
  });
  assert.deepEqual(moved.active, { [LINUX]: '0.1.0' });
  const linuxRow = await page.within(60000, () =>
    document
      .querySelector('slicc-app')
      .model.updates.packages()
      .find((item) => item.id === 'linux' && /moved to/.test(item.log ?? ''))
  );
  assert.equal(linuxRow.log, `${LINUX}@0.1.0 moved to /opt/slicc/runtimes`);
  const global = await sh(
    page,
    'ls -d /usr/local/share/pnpm/global/v11/*/node_modules/@ai-ecoverse/slicc-linux 2>/dev/null | wc -l'
  );
  assert.equal(global.stdout.trim(), '0');
  const ran = await sh(page, './hello');
  assert.equal(ran.status, 0, ran.stderr);
});
