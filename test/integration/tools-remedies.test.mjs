import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { after, test } from 'node:test';
import { download } from '../../node_modules/@ai-ecoverse/slicc-shared-web/harness/cdn.mjs';
import { boot } from './bios.mjs';
import { launch } from './chrome.mjs';

const chrome = await launch({ timeout: 400000 });
after(() => chrome.close());

const FLAGS =
  '--ignore-scripts --ignore-pnpmfile --config.userconfig=/dev/null --config.verify-store-integrity=true';
const WORKSPACE = "autoInstallPeers: false\nminimumReleaseAgeExclude:\n  - '@ai-ecoverse/*'\n";
const TZ = 'https://registry.npmjs.org/@ai-ecoverse/tzdata/-/tzdata-2026.6.0-1.tgz';

function walk(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const at = join(dir, name);
    if (statSync(at).isDirectory()) out.push(...walk(at));
    else out.push(at);
  }
  return out;
}

async function archives() {
  const work = mkdtempSync(join(tmpdir(), 'tz-'));
  const orig = await download(TZ);
  writeFileSync(join(work, 'orig.tgz'), orig);
  mkdirSync(join(work, 'x'));
  execFileSync('tar', ['xzf', join(work, 'orig.tgz'), '-C', join(work, 'x')]);
  const zones = join(work, 'x/package/share/zoneinfo');
  const seen = new Map();
  const links = [];
  for (const file of walk(zones).sort()) {
    const sum = createHash('sha256').update(readFileSync(file)).digest('hex');
    const rel = relative(zones, file);
    if (!seen.has(sum) || rel.endsWith('.tab') || rel === 'tzdata.zi' || rel === 'leapseconds') {
      if (!seen.has(sum)) seen.set(sum, rel);
      continue;
    }
    links.push([rel, seen.get(sum)]);
  }
  const full = join(work, 'full.tgz');
  execFileSync('tar', ['czf', full, '-C', zones, '.']);
  const linked = join(work, 'linked');
  execFileSync('cp', ['-R', zones, linked]);
  for (const [rel, target] of links) {
    const at = join(linked, rel);
    rmSync(at);
    symlinkSync(relative(dirname(at), join(linked, target)), at);
  }
  const withLinks = join(work, 'links.tgz');
  execFileSync('tar', ['czf', withLinks, '-C', linked, '.']);
  const pkgA = join(work, 'a/package/share/zoneinfo');
  mkdirSync(pkgA, { recursive: true });
  execFileSync('cp', ['-R', `${zones}/.`, pkgA]);
  for (const [rel] of links) rmSync(join(pkgA, rel));
  writeFileSync(join(work, 'a/package/share/links'), links.map(([a, b]) => `${b} ${a}`).join('\n'));
  writeFileSync(
    join(work, 'a/package/package.json'),
    JSON.stringify({ name: '@x/tz-a', version: '1.0.0', files: ['share'] })
  );
  const tarA = join(work, 'tz-a.tgz');
  execFileSync('tar', ['czf', tarA, '-C', join(work, 'a'), 'package']);
  mkdirSync(join(work, 'b/package/share'), { recursive: true });
  execFileSync('cp', [withLinks, join(work, 'b/package/share/zoneinfo.tgz')]);
  writeFileSync(
    join(work, 'b/package/package.json'),
    JSON.stringify({ name: '@x/tz-b', version: '1.0.0', files: ['share'] })
  );
  const tarB = join(work, 'tz-b.tgz');
  execFileSync('tar', ['czf', tarB, '-C', join(work, 'b'), 'package']);
  console.log(
    `tzdata: ${walk(zones).length} files, ${seen.size} distinct, ${links.length} aliases; full.tgz ${statSync(full).size} B, links.tgz ${statSync(withLinks).size} B`
  );
  return {
    'orig.tgz': orig,
    'full.tgz': readFileSync(full),
    'links.tgz': readFileSync(withLinks),
    'tz-a.tgz': readFileSync(tarA),
    'tz-b.tgz': readFileSync(tarB),
  };
}

async function sh(page, command) {
  return page.evaluate(async (command) => {
    globalThis.expClient ??= await globalThis.sliccKernelClient();
    const start = performance.now();
    const { status, stdout, stderr } = await globalThis.expClient.run(
      ['timeout', '300', 'bash', '-c', command],
      { cwd: '/' }
    );
    return {
      ms: Math.round(performance.now() - start),
      status,
      out: `${stdout ?? ''}${stderr ?? ''}`.trim().slice(-6000),
    };
  }, command);
}

async function put(page, path, bytes) {
  await page.evaluate(
    async ([path, data]) => {
      globalThis.expClient ??= await globalThis.sliccKernelClient();
      const raw = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
      await globalThis.expClient.fs.writeFile(path, raw);
    },
    [path, Buffer.from(bytes).toString('base64')]
  );
}

async function project(page, name, deps) {
  const dir = `/home/x/${name}`;
  const manifest = JSON.stringify({ name: 'exp', private: true, dependencies: deps });
  await sh(
    page,
    `rm -rf ${dir} && mkdir -p ${dir} && printf '%s' '${manifest}' > ${dir}/package.json && printf '%s' "${WORKSPACE}" > ${dir}/pnpm-workspace.yaml`
  );
  const ran = await sh(
    page,
    `cd ${dir} && pnpm install ${FLAGS} --config.store-dir=/home/x/store-${name}`
  );
  console.log(
    `experiment ${name}: pnpm install ${ran.ms} ms (status ${ran.status}) ${ran.out.split('\n').at(-1)}`
  );
  return dir;
}

test('round one with and without ncurses, and the two tzdata remedies, timed in the kernel', {
  timeout: 40 * 60 * 1000,
}, async (t) => {
  const page = await chrome.page(t);
  await page.init('() => { globalThis.sliccKernelDebug = true; }');
  await boot(page);
  const blobs = await archives();
  await sh(page, 'mkdir -p /home/x');
  for (const [name, bytes] of Object.entries(blobs)) await put(page, `/home/x/${name}`, bytes);
  console.log((await sh(page, 'ls -l /home/x')).out);
  const deps = JSON.parse((await sh(page, 'cat /opt/slicc/tools/package.json')).out).dependencies;
  const pick = (names) =>
    Object.fromEntries(names.map((one) => [`@ai-ecoverse/${one}`, deps[`@ai-ecoverse/${one}`]]));
  const first = [
    'wasm-grep',
    'wasm-sed',
    'wasm-curl',
    'wasm-tar',
    'wasm-gzip',
    'wasm-jq',
    'wasi-ripgrep',
  ];
  for (let i = 0; i < 2; i += 1) {
    await project(page, `first-${i}`, pick(first));
    await project(page, `first-ncurses-${i}`, pick([...first, 'wasm-ncurses-utils']));
    await project(page, `ncurses-${i}`, pick(['wasm-ncurses-utils']));
    await project(page, `orig-${i}`, { '@ai-ecoverse/tzdata': 'file:/home/x/orig.tgz' });
    const a = await project(page, `a-${i}`, { '@x/tz-a': 'file:/home/x/tz-a.tgz' });
    const listed = (await sh(page, `cat ${a}/node_modules/@x/tz-a/share/links`)).out;
    const linkA = await page.evaluate(
      async ([base, listed]) => {
        globalThis.expClient ??= await globalThis.sliccKernelClient();
        const { fs } = globalThis.expClient;
        const start = performance.now();
        const made = new Set();
        let n = 0;
        for (const line of listed.split('\n').filter(Boolean)) {
          const [to, from] = line.split(' ');
          const dir = from.includes('/') ? `${base}/${from.slice(0, from.lastIndexOf('/'))}` : base;
          if (!made.has(dir)) {
            made.add(dir);
            await fs.mkdir(dir, { recursive: true }).catch(() => {});
          }
          await fs.symlink(`${base}/${to}`, `${base}/${from}`);
          n += 1;
        }
        return { ms: Math.round(performance.now() - start), n };
      },
      [`${a}/node_modules/@x/tz-a/share/zoneinfo`, listed]
    );
    const linkCheck = await sh(
      page,
      `find ${a}/node_modules/@x/tz-a/share/zoneinfo -type l | wc -l; TZ=:${a}/node_modules/@x/tz-a/share/zoneinfo/US/Eastern date -d @0 +%Z`
    );
    console.log(
      `experiment a-${i} links: ${linkA.ms} ms for ${linkA.n} fs.symlink calls; ${linkCheck.out}`
    );
    const b = await project(page, `b-${i}`, { '@x/tz-b': 'file:/home/x/tz-b.tgz' });
    const unpack = await sh(
      page,
      `mkdir -p /home/x/zb-${i} && tar xzf ${b}/node_modules/@x/tz-b/share/zoneinfo.tgz -C /home/x/zb-${i} && echo files $(find /home/x/zb-${i} -type f | wc -l) links $(find /home/x/zb-${i} -type l | wc -l)`
    );
    console.log(
      `experiment b-${i} unpack: ${unpack.ms} ms (status ${unpack.status}) ${unpack.out}`
    );
    const full = await sh(
      page,
      `mkdir -p /home/x/zf-${i} && tar xzf /home/x/full.tgz -C /home/x/zf-${i} && echo files $(find /home/x/zf-${i} -type f | wc -l)`
    );
    console.log(`experiment full-${i} unpack: ${full.ms} ms (status ${full.status}) ${full.out}`);
    const check = await sh(
      page,
      `TZ=America/Argentina/ComodRivadavia date -d @0 2>&1; ls -l /home/x/zb-${i}/US/Eastern; TZ=:/home/x/zb-${i}/US/Eastern date -d @0 +%Z`
    );
    console.log(`experiment check-${i}: ${check.out}`);
  }
});
