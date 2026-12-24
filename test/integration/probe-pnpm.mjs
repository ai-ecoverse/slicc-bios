import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { gunzipSync } from 'node:zlib';
import { unpackTar } from 'modern-tar';
import { download } from '../../node_modules/@ai-ecoverse/slicc-shared-web/harness/cdn.mjs';
import { boot } from './bios.mjs';
import { launch } from './chrome.mjs';

const REGISTRY = 'https://registry.npmjs.org/';
const BUILDS = ['12.9.1-23', '12.29.0-1', '12.30.1-1'];
const tools = JSON.parse(
  await readFile(new URL('../../src/packages/tools.json', import.meta.url), 'utf8')
);
const wanted = {};
for (const name of Object.keys(tools))
  wanted[name] = JSON.parse(await download(`${REGISTRY}${name}/latest`)).version;

async function timed([build, folder, files, dependencies]) {
  const client = await globalThis.sliccKernelClient();
  const HOME = `/srv/${folder}/home`;
  const at = '/node_modules/@ai-ecoverse/wasi-pnpm';
  if (files)
    for (const [path, data] of files)
      await client.fs.writeFile(`${at}/${path}`, Uint8Array.fromBase64(data));
  await client.fs.mkdir(HOME, { recursive: true });
  await client.fs.writeFile(
    `/srv/${folder}/package.json`,
    JSON.stringify({ name: 't', private: true, dependencies })
  );
  await client.fs.writeFile(
    `/srv/${folder}/pnpm-workspace.yaml`,
    "autoInstallPeers: false\nminimumReleaseAgeExclude:\n  - '@ai-ecoverse/*'\n"
  );
  const out = { build };
  const go = async (name, args) => {
    const started = performance.now();
    const stages = {};
    let events = 0;
    const heard = (chunk) => {
      for (const line of chunk.split('\n')) {
        events += 1;
        const stage = /"stage":"(\w+)"/.exec(line)?.[1];
        if (stage) stages[stage] = Math.round(performance.now() - started);
      }
    };
    const { status, stderr } = await client.run(
      [
        'pnpm',
        'install',
        ...args,
        '--ignore-scripts',
        `--config.store-dir=/srv/${folder}/store`,
        '--reporter=ndjson',
      ],
      { cwd: `/srv/${folder}`, env: { HOME, NODE_OPTIONS: '' }, onStdout: heard, onStderr: heard }
    );
    out[name] = { ms: Math.round(performance.now() - started), status, events, stages };
    if (status) out[name].said = stderr.slice(-400);
  };
  const version = await client.run(['pnpm', '--version'], { cwd: '/' });
  out.version = version.stdout.trim();
  await go('resolve', ['--lockfile-only']);
  await go('install', ['--frozen-lockfile']);
  await go('again', ['--frozen-lockfile']);
  return out;
}

export function probe(round) {
  test(`pnpm builds installing SLICC's tools, ${round}`, { timeout: 14 * 60 * 1000 }, async (t) => {
    const chrome = await launch({ tools: false, timeout: 120000 });
    t.after(() => chrome.close());
    const page = await chrome.page(t);
    await page.init('() => { globalThis.sliccKernelDebug = true; }');
    await page.goto('/#users=off');
    await boot(page, ['slicc:/home# ', 'slicc:/home$ '], { tools: false });
    const order = round % 2 ? BUILDS : BUILDS.toReversed();
    for (const build of [...order, ...order]) {
      const tarball = await download(`${REGISTRY}@ai-ecoverse/wasi-pnpm/-/wasi-pnpm-${build}.tgz`);
      const files = (await unpackTar(gunzipSync(tarball)))
        .filter(({ data }) => data)
        .map(({ header, data }) => [
          header.name.replace(/^package\//, ''),
          Buffer.from(data).toString('base64'),
        ]);
      const folder = `t${Math.random().toString(36).slice(2, 8)}`;
      const found = await page.evaluate(timed, [build, folder, files, wanted]);
      console.log(`probe-pnpm: ${JSON.stringify(found)}`);
    }
  });
}
