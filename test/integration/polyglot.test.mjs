import assert from 'node:assert/strict';
import { readdir, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { env } from 'node:process';
import { after, test } from 'node:test';
import { toolsSettled } from './bios.mjs';
import { NEEDS_TARBALL, place, sh } from './boxes.mjs';
import { launch } from './chrome.mjs';
import { BINARIES, binary } from './polyglot-binaries.mjs';
import {
  actPackage,
  catalogOf,
  manifestOf,
  runtimeRegistry,
  runtimesStatus,
  seven,
  warmed,
  withDependencies,
} from './runtimes.mjs';

const LINUX = '@ai-ecoverse/slicc-linux';
const UNKERNEL = '@ai-ecoverse/wasm-unkernel';
const UNRELEASED = '0.0.1-e2e';
const WIN64 = env.SLICC_POLYGLOT_WIN64 === '1';
const ROWS = [
  '@ai-ecoverse/slicc-linux',
  '@ai-ecoverse/slicc-alpine',
  '@ai-ecoverse/slicc-debian',
  '@ai-ecoverse/slicc-box64',
  '@ai-ecoverse/slicc-windows',
  '@ai-ecoverse/wine64-fs',
  '@ai-ecoverse/slicc-darwin',
];

async function tarballs() {
  const found = [];
  for (const path of (env.SLICC_RUNTIME_TARBALLS ?? '').split(':').filter(Boolean)) {
    const info = await stat(path);
    if (!info.isDirectory()) found.push(path);
    else
      for (const name of (await readdir(path)).filter((one) => one.endsWith('.tgz')).sort())
        found.push(join(path, name));
  }
  return found;
}

const files = await tarballs();
const RUNTIMES = [LINUX, '@ai-ecoverse/slicc-windows', '@ai-ecoverse/slicc-darwin'];
async function unpublished() {
  const found = await Promise.all(
    RUNTIMES.map((name) =>
      fetch(`https://registry.npmjs.org/${name}/latest`, { signal: AbortSignal.timeout(30000) })
        .then((response) => (response.ok ? response.json() : null))
        .then((doc) => (doc?.version && doc.version !== '0.0.0' ? null : name))
        .catch(() => name)
    )
  );
  return found.filter(Boolean);
}
const missing = files.length ? [] : await unpublished();
const NEEDS =
  NEEDS_TARBALL ||
  (missing.length > 0 &&
    `${missing.join(', ')} ${missing.length > 1 ? 'are' : 'is'} not on npm yet: set SLICC_RUNTIME_TARBALLS to packed runtimes (files or folders, colon-separated)`);

const chrome = await launch({ timeout: 600000, intercept: [] });
after(() => chrome.close());

if (!NEEDS && files.length) {
  const loaded = await Promise.all(files.map((file) => readFile(file)));
  const manifests = await Promise.all(loaded.map(manifestOf));
  const engine = manifests.find((manifest) => manifest.name === UNKERNEL);
  const needs = (manifest) =>
    manifest.name === LINUX && engine && !manifest.dependencies?.[UNKERNEL]
      ? { [UNKERNEL]: engine.version }
      : {};
  const bytes = await Promise.all(
    loaded.map((tarball, at) => {
      const manifest = manifests[at];
      const deps = needs(manifest);
      const placeholder = manifest.version === '0.0.0';
      if (!placeholder && !Object.keys(deps).length) return tarball;
      return withDependencies(tarball, deps, placeholder ? { version: UNRELEASED } : {});
    })
  );
  await warmed(manifests, manifests, ROWS);
  const { large } = await runtimeRegistry(chrome, bytes);
  after(() => large.close());
}

const URL_ONE = 'http://registry.npmjs.org/unkernel';
const FILTER_ONE = `"url = \\"${URL_ONE}/" + .["dist-tags"].latest + "\\""`;
const FILTER_TWO = `"url = \\"" + (.dist.tarball | sub("^https:"; "http:")) + "\\""`;
const WRITE_OUT = "'%{http_code} %{size_download} bytes\\n'";

export function pipeline([one, two, three]) {
  return [
    `./${one} -s ${URL_ONE}`,
    `jq -r '${FILTER_ONE}'`,
    `./${two} -s -K -`,
    `jq -r '${FILTER_TWO}'`,
    `./${three} -s -K - -o /dev/null -w ${WRITE_OUT}`,
  ].join(' | ');
}

const line = (label, name) =>
  `  Install / Update → Optional packages → ${label}, or: pnpm add -g @ai-ecoverse/${name}`;
const MISSING = {
  'curl-linux': [
    'a Linux program (ELF 64-bit aarch64, static). SLICC can run it with Linux:',
    line('Linux', 'slicc-linux'),
  ],
  'curl.exe': [
    'a Windows program (PE32 i386, console). SLICC can run it with Windows:',
    line('Windows', 'slicc-windows'),
  ],
  'curl-macos': [
    'a macOS program (Mach-O 64-bit arm64). SLICC can run it with macOS:',
    line('macOS', 'slicc-darwin'),
  ],
};

const said = (name, lines) => [`./${name}: ${lines[0]}`, ...lines.slice(1), ''].join('\n');
const DEMO = '/home/demo';

test('the polyglot pipeline: a Linux, a Windows and a macOS curl in one pipe, installed from Install / Update', {
  skip: NEEDS,
}, async (t) => {
  await catalogOf(chrome, ROWS);
  const page = await seven(chrome, t);
  await toolsSettled(page);
  const names = ['curl-linux', 'curl.exe', 'curl-macos', ...(WIN64 ? ['curl64.exe'] : [])];
  for (const name of names) await place(page, `${DEMO}/${name}`, await binary(name));
  const chmod = await sh(page, `chmod 755 ${names.join(' ')}`, DEMO);
  assert.equal(chmod.status, 0, chmod.stderr);

  for (const name of Object.keys(MISSING)) {
    const run = await sh(page, `./${name} --version`, DEMO);
    assert.equal(run.status, 126, `${name}: ${run.stderr}`);
    assert.equal(run.stderr, said(name, MISSING[name]));
  }
  const stub = await sh(
    page,
    `${pipeline(['curl-linux', 'curl.exe', 'curl-macos'])}; echo "\${PIPESTATUS[@]}"`,
    DEMO
  );
  assert.equal(stub.stdout.trim(), '126 0 126 0 126', stub.stderr);

  const install = async (id) =>
    assert.equal(await actPackage(page, id, 'install', { budget: 20 * 60 * 1000 }), 'ok', id);
  await install('macos');
  await page.evaluate(
    async (script, cwd) => {
      globalThis.sliccTestClient ??= await globalThis.sliccKernelClient();
      globalThis.sliccColdDarwin = null;
      globalThis.sliccTestClient.run(['bash', '-c', script], { cwd }).then(
        (result) => {
          globalThis.sliccColdDarwin = result;
        },
        (error) => {
          globalThis.sliccColdDarwin = { status: null, stdout: '', stderr: error.message };
        }
      );
    },
    './curl-macos --version',
    DEMO
  );
  for (const id of ['linux', 'windows']) await install(id);
  if (WIN64) {
    const needs = await sh(page, './curl64.exe --version', DEMO);
    assert.equal(needs.status, 126, needs.stderr);
    assert.match(
      needs.stderr,
      /^\.\/curl64\.exe: a Windows program \(PE32\+ x86-64, console\)\. SLICC can run it with Debian Linux root image, x86-64 Linux \(box64\) and 64-bit Windows \(Wine\):\n/
    );
    await install('wine64');
  }
  const engines = await sh(page, 'ls /opt/slicc/runtimes/node_modules/@ai-ecoverse');
  assert.match(engines.stdout, /wasm-unkernel/);
  const { active, errors } = await runtimesStatus(page);
  assert.deepEqual(errors, {});
  assert.deepEqual(Object.keys(active).sort(), [
    '@ai-ecoverse/slicc-darwin',
    '@ai-ecoverse/slicc-linux',
    '@ai-ecoverse/slicc-windows',
  ]);

  const versions = {};
  for (const name of ['curl-linux', 'curl.exe'])
    versions[name] = await sh(page, `./${name} --version`, DEMO);
  versions['curl-macos'] = await page.within(20 * 60 * 1000, () => globalThis.sliccColdDarwin);
  for (const name of Object.keys(MISSING)) {
    const version = versions[name];
    assert.equal(version.status, 0, `${name}: ${version.stderr}`);
    assert.match(version.stdout, /^curl 8\./, name);
  }
  const legs = WIN64
    ? ['curl-linux', 'curl64.exe', 'curl-macos']
    : ['curl-linux', 'curl.exe', 'curl-macos'];
  for (const round of [1, 2]) {
    const started = Date.now();
    const run = await sh(page, `${pipeline(legs)}; echo "\${PIPESTATUS[@]}" >&2`, DEMO);
    assert.equal(run.status, 0, run.stderr);
    assert.match(run.stdout.trim(), /^200 \d+ bytes$/, run.stderr);
    assert.match(run.stderr.trim().split('\n').at(-1), /^0 0 0 0 0$/);
    console.log(
      `POLYGLOT round ${round}: ${legs.join(' | ')} in ${((Date.now() - started) / 1000).toFixed(1)} s`
    );
  }
  console.log(
    Object.entries(BINARIES)
      .map(([name, { who }]) => `${name}: ${who}`)
      .join('\n')
  );
});
