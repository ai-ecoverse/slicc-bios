import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { download } from '../../node_modules/@ai-ecoverse/slicc-shared-web/harness/cdn.mjs';
import { boot, toolsSettled } from './bios.mjs';
import { launch } from './chrome.mjs';
import { deployed } from './older-packages.mjs';

const REGISTRY = 'https://registry.npmjs.org/';
const BUILDS = ['12.9.1-23', '12.29.0-1', '12.30.1-1'];
const tools = JSON.parse(
  await readFile(new URL('../../src/packages/tools.json', import.meta.url), 'utf8')
);
const wanted = {};
for (const name of Object.keys(tools))
  wanted[name] = JSON.parse(await download(`${REGISTRY}${name}/latest`)).version;

const INTEGRITY = {
  '12.9.1-23':
    'sha512-SKou3IpAhG9UWJY5YemPiXdfRU9SI04YQEgneh8Uok+FngcYFjY7dOSyJLcara951m6QjrWF8PiZg5cKIsrpSA==',
  '12.29.0-1':
    'sha512-80Z21Tl4MNiAmZMFqO/S5urVbdnIkZNsd2o2sRLxV1ql30Cb+jOaxW84HRlFvalldgygSVgyy0g/ZRgV6fhdWQ==',
  '12.30.1-1':
    'sha512-GW8KkF3joA3RGt3t5hweJYlnoGcNlcVWtwBXF36MFRf9QGU3aF1W0pGFCLTYqeVmQ35/Wqf6MhVoLBEMj4thFA==',
};

async function timed([build, folder, dependencies]) {
  const client = await globalThis.sliccKernelClient();
  const HOME = `/srv/${folder}/home`;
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

const { version: SHIPPED, integrity } = JSON.parse(
  await readFile(new URL('../../src/packages/package-lock.json', import.meta.url), 'utf8')
).packages['node_modules/@ai-ecoverse/wasi-pnpm'];

export function probe(round) {
  for (const build of [...BUILDS, ...BUILDS.toReversed()].slice(round === 1 ? 0 : 3).slice(0, 3))
    for (const turn of [1, 2])
      test(`first start with pnpm ${build}, ${round}.${turn}`, {
        timeout: 8 * 60 * 1000,
      }, async (t) => {
        const chrome = await launch({ timeout: 120000 });
        t.after(() => chrome.close());
        const page = await chrome.page(t);
        deployed(
          chrome.overrides,
          build === SHIPPED
            ? []
            : [
                [SHIPPED, build],
                [integrity, INTEGRITY[build]],
              ]
        );
        await page.init('() => { globalThis.sliccKernelDebug = true; }');
        const started = Date.now();
        await boot(page, ['slicc:/home# ', 'slicc:/home$ '], { tools: false });
        const shell = Date.now() - started;
        await toolsSettled(page);
        const settled = Date.now() - started;
        const alone = await page.evaluate(timed, [build, `t${turn}`, wanted]);
        console.log(`probe-pnpm: ${JSON.stringify({ round, turn, shell, settled, ...alone })}`);
      });
}
