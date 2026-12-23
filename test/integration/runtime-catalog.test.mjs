import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { missingText, NEEDS_TARBALL, PROGRAMS, place, sh } from './boxes.mjs';
import { launch } from './chrome.mjs';
import {
  actPackage,
  catalogOf,
  pack,
  releasesOf,
  row,
  runtimeRegistry,
  runtimesStatus,
  seven,
} from './runtimes.mjs';

const chrome = await launch({ tools: false, intercept: [] });
after(() => chrome.close());

const LINUX = '@ai-ecoverse/slicc-linux';
const ENGINE = '@ai-ecoverse/wasm-unkernel';
const DEBIAN = '@ai-ecoverse/slicc-debian';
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
  const read = async (pkg, file) => {
    const response = await fetch(host.files(pkg, file), { cache: 'no-store' });
    return response.ok ? response.text() : undefined;
  };
  await host.serveFacade('linux', () => {
    let got = '';
    const conn = { onmessage: null, onclose: null, close() {} };
    conn.send = async (bytes) => {
      got += new TextDecoder().decode(bytes);
      if (!got.endsWith('\\n')) return;
      const engine = await read('${ENGINE}', 'engine.txt');
      const image = await read('${DEBIAN}', 'rootfs/image.txt');
      const said = { engine, image, argv: JSON.parse(got) };
      conn.onmessage(new TextEncoder().encode(JSON.stringify(said)));
      conn.onclose();
    };
    return conn;
  });
  return { stop() {} };
}
`;

const linuxAt = (version, engine) =>
  pack({
    'package.json': JSON.stringify({
      name: LINUX,
      version,
      type: 'module',
      dependencies: { [ENGINE]: engine },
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
const engineAt = (version, unkernel, text) =>
  pack({
    'package.json': JSON.stringify({ name: ENGINE, version, slicc: { unkernel } }),
    'engine.txt': text,
  });
const debianAt = (version, built, text) =>
  pack({
    'package.json': JSON.stringify({
      name: DEBIAN,
      version,
      slicc: { rootfs: { distro: 'debian', image: 'rootfs/image.txt', ...built } },
    }),
    'rootfs/image.txt': text,
  });
const OLD = { abi: 4, base: 'base-old' };
const NEW = { abi: 7, base: 'base-new' };
const DARWIN = '@ai-ecoverse/slicc-darwin';
const placeholder = await pack({
  'package.json': JSON.stringify({ name: DARWIN, version: '0.0.0' }),
});
const { releases } = await runtimeRegistry(chrome, [
  await linuxAt('0.1.0', '0.0.1-1'),
  await engineAt('0.0.1-1', OLD, 'the fake engine'),
  await debianAt('0.0.1-1', OLD, 'the old image'),
  placeholder,
]);

async function ready(t, names = [LINUX, DARWIN]) {
  await catalogOf(chrome, names);
  const page = await seven(chrome, t);
  await place(page, '/home/hello', PROGRAMS['hello-aarch64'].bytes);
  await sh(page, 'chmod 755 /home/hello');
  return page;
}

const projectOf = (page) =>
  sh(
    page,
    'cat /opt/slicc/runtimes/package.json; ls /opt/slicc/runtimes/node_modules/@ai-ecoverse'
  );

test('Install / Update installs a runtime into /opt/slicc/runtimes and Remove takes it out', async (t) => {
  const page = await ready(t);
  assert.equal((await row(page, 'linux')).state, 'available');
  assert.equal(await actPackage(page, 'linux', 'install'), 'ok');
  const installed = await row(page, 'linux');
  assert.equal(installed.state, 'installed');
  assert.deepEqual(installed.installs, [
    { version: '0.1.0', where: '/opt/slicc/runtimes', manager: 'panel' },
  ]);
  assert.deepEqual((await runtimesStatus(page)).active, { [LINUX]: '0.1.0' });
  const listed = await projectOf(page);
  assert.match(listed.stdout, /"@ai-ecoverse\/slicc-linux": "0\.1\.0"/);
  assert.match(listed.stdout, /wasm-unkernel/);
  const ran = await sh(page, 'linux ./hello a b');
  assert.equal(ran.status, 0, ran.stderr);
  assert.deepEqual(JSON.parse(ran.stdout), {
    engine: 'the fake engine',
    argv: ['./hello', 'a', 'b'],
  });
  const shell = await sh(page, 'echo hi > /opt/slicc/runtimes/x 2>&1; echo $?');
  assert.notEqual(shell.stdout.trim().split('\n').at(-1), '0', shell.stdout);

  assert.equal(await actPackage(page, 'linux', 'remove'), 'ok');
  assert.deepEqual((await runtimesStatus(page)).active, {});
  assert.equal((await row(page, 'linux')).state, 'available');
  const gone = await projectOf(page);
  assert.doesNotMatch(gone.stdout, /slicc-linux/);
  const none = await sh(page, 'command -v linux');
  assert.notEqual(none.status, 0);
});

test('a binary runs through the installed runtime by its first bytes, and says what to install once it is removed', {
  skip: NEEDS_TARBALL,
}, async (t) => {
  const page = await ready(t);
  const before = await sh(page, './hello a');
  assert.equal(before.status, 126);
  assert.equal(before.stderr, missingText('./hello', 'hello-aarch64'));
  assert.equal(await actPackage(page, 'linux', 'install'), 'ok');
  const ran = await sh(page, './hello a b');
  assert.equal(ran.status, 0, ran.stderr);
  assert.deepEqual(JSON.parse(ran.stdout), {
    engine: 'the fake engine',
    argv: ['--binfmt', './hello', './hello', 'a', 'b'],
  });
  assert.equal(await actPackage(page, 'linux', 'remove'), 'ok');
  const after = await sh(page, './hello');
  assert.equal(after.status, 126);
  assert.equal(after.stderr, missingText('./hello', 'hello-aarch64'));
});

test('a runtime added with pnpm add -g moves into /opt/slicc/runtimes', async (t) => {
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
  const ran = await sh(page, 'linux ./hello');
  assert.equal(ran.status, 0, ran.stderr);
});

test("npm's 0.0.0 placeholder is never offered, and never moved in from pnpm add -g", async (t) => {
  const page = await ready(t);
  const macos = await page.within(60000, () =>
    document
      .querySelector('slicc-app')
      .model.updates.packages()
      .find((item) => item.id === 'macos' && item.withheld)
  );
  assert.equal(macos.withheld, 'npm has only a placeholder');
  assert.equal(macos.version, null);
  assert.equal(macos.offered, null);
  assert.deepEqual(macos.actions, []);
  const added = await sh(page, `pnpm add -g ${DARWIN}@0.0.0`, '/root');
  assert.equal(added.status, 0, added.stderr);
  const said = await page.within(300000, () =>
    document
      .querySelector('slicc-app')
      .model.updates.packages()
      .find((item) => item.id === 'macos' && /wasn't moved/.test(item.log ?? ''))
  );
  assert.match(said.log, /Not offered: 0\.0\.0 is npm's placeholder, not a release\./);
  assert.deepEqual((await runtimesStatus(page)).active, {});
  const project = await projectOf(page);
  assert.doesNotMatch(project.stdout, /slicc-darwin/);
  const global = await sh(
    page,
    'ls -d /usr/local/share/pnpm/global/v11/*/node_modules/@ai-ecoverse/slicc-darwin 2>/dev/null | wc -l'
  );
  assert.equal(global.stdout.trim(), '0');
});

test('Update on Linux takes the installed root image along, and a program from the new image runs without a reload', async (t) => {
  const page = await ready(t, [LINUX, DEBIAN]);
  assert.equal(await actPackage(page, 'debian', 'install'), 'ok');
  const before = await sh(page, 'linux ./hello');
  assert.equal(before.status, 0, before.stderr);
  assert.deepEqual(JSON.parse(before.stdout), {
    engine: 'the fake engine',
    image: 'the old image',
    argv: ['./hello'],
  });
  const next = await releasesOf([
    await linuxAt('0.2.0', '0.0.2-1'),
    await engineAt('0.0.2-1', NEW, 'the new engine'),
    await debianAt('0.0.2-1', NEW, 'the new image'),
  ]);
  const old = releases.splice(0, releases.length, ...next);
  t.after(() => releases.splice(0, releases.length, ...old));
  assert.equal(await actPackage(page, 'linux', 'refresh'), 'ok');
  assert.deepEqual((await row(page, 'linux')).actions, ['update', 'remove']);
  assert.equal(await actPackage(page, 'linux', 'update'), 'ok');
  assert.equal((await row(page, 'linux')).version, '0.2.0');
  assert.equal((await row(page, 'debian')).version, '0.0.2-1');
  const after = await sh(page, 'linux ./hello');
  assert.equal(after.status, 0, after.stderr);
  assert.deepEqual(JSON.parse(after.stdout), {
    engine: 'the new engine',
    image: 'the new image',
    argv: ['./hello'],
  });
});
