import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { argv, env, exit } from 'node:process';
import { fileURLToPath } from 'node:url';
import { init, parse } from 'es-module-lexer';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
export const DIR = 'test/integration';
export const LINKS = 'test/unit/integration';
export const PORTS = '9300-9309';
const LAUNCHERS = new Set([`${DIR}/chrome.mjs`, `${DIR}/cli.mjs`]);
const HARNESS = /(^|\/)@ai-ecoverse\/slicc-shared-web\/harness(\/|$)/;
const SAFE_HARNESS = /\/harness\/(cdn|global|server|util)\.mjs$/;
const BROWSER_PACKAGES = /^(playwright-core|puppeteer-core|@ai-ecoverse\/slicc-cdp)(\/|$)/;
const FALLBACK = /\?\?\s*(['"])([^'"]+)\1\s*$/;

await init;

const posix = (path) => path.split(sep).join('/');

function imports(file) {
  const source = readFileSync(file, 'utf8');
  const [found] = parse(source);
  return found.flatMap(({ type, specifier, glob, start, end }) => {
    if (type === 'import-meta') return [];
    if (specifier !== undefined && !glob) return [{ spec: specifier }];
    if (glob && !specifier.startsWith('.')) return [];
    const fallback = glob ? undefined : source.slice(start, end).trim().match(FALLBACK)?.[2];
    if (!glob && fallback === undefined) return [];
    return [{ spec: fallback, fallback: fallback !== undefined }];
  });
}

function why(root, file, seen) {
  if (seen.has(file)) return undefined;
  seen.add(file);
  for (const { spec, fallback } of imports(join(root, file))) {
    if (spec === undefined) return `${file} imports a module it names at run time`;
    if (BROWSER_PACKAGES.test(spec)) return `${file} imports ${spec}`;
    if (!spec.startsWith('.')) {
      if (HARNESS.test(spec) && !SAFE_HARNESS.test(spec)) return `${file} imports ${spec}`;
      continue;
    }
    const target = posix(relative(root, resolve(dirname(join(root, file)), spec)));
    if (LAUNCHERS.has(target)) return `${file} imports ${target}`;
    if (HARNESS.test(target)) {
      if (!SAFE_HARNESS.test(target)) return `${file} imports ${target}`;
      continue;
    }
    if (fallback || !target.startsWith('test/') || !/\.m?js$/.test(target)) continue;
    if (!existsSync(join(root, target))) continue;
    const reason = why(root, target, seen);
    if (reason) return reason;
  }
  return undefined;
}

export function tests(root = ROOT) {
  return readdirSync(join(root, DIR))
    .filter((name) => name.endsWith('.test.mjs'))
    .sort()
    .map((name) => `${DIR}/${name}`);
}

export function browser(root, file) {
  return why(root, file, new Set());
}

export function browserFree(root = ROOT) {
  return tests(root).filter((file) => browser(root, file) === undefined);
}

export const outsideGit = (vars) =>
  Object.fromEntries(Object.entries(vars).filter(([key]) => !key.startsWith('GIT_')));

function git(root, ...args) {
  const run = spawnSync('git', args, { cwd: root, encoding: 'utf8', env: outsideGit(env) });
  return run.status === 0 ? run.stdout.split('\n').filter(Boolean) : [];
}

export function changed(root = ROOT) {
  const base = git(root, 'merge-base', 'HEAD', 'origin/main')[0] ?? 'HEAD';
  return new Set([
    ...git(root, 'diff', '--name-only', '--relative', base, '--', DIR),
    ...git(root, 'ls-files', '--others', '--exclude-standard', '--', DIR),
  ]);
}

export function wrapper(root, file) {
  const at = join(root, LINKS, file.slice(DIR.length + 1));
  const to = (path) => {
    const rel = posix(relative(dirname(at), join(root, path)));
    return rel.startsWith('.') ? rel : `./${rel}`;
  };
  const fallbacks = imports(join(root, file))
    .filter(({ fallback }) => fallback)
    .map(({ spec }) => posix(relative(root, resolve(dirname(join(root, file)), spec))));
  const lines = [...fallbacks, file].map((path) => `import '${to(path)}';`);
  return { path: at, text: `${lines.join('\n')}\n` };
}

export function link(root = ROOT, wanted = changed(root)) {
  rmSync(join(root, LINKS), { recursive: true, force: true });
  const linked = browserFree(root).filter((file) => wanted.has(file));
  for (const file of linked) {
    const { path, text } = wrapper(root, file);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
  }
  return linked;
}

export function noBrowser() {
  return join(mkdtempSync(join(tmpdir(), 'bios-no-browser-')), 'chrome');
}

export function run(root = ROOT, names = []) {
  const files = browserFree(root).filter(
    (file) => names.length === 0 || names.some((name) => file.includes(name))
  );
  if (files.length === 0) {
    console.error(`browser-free: FAIL no browser-free test file matches ${names.join(' ')}`);
    return 1;
  }
  return guarded(root, process.execPath, [
    '--test',
    '--test-concurrency=1',
    '--test-timeout=900000',
    ...files,
  ]);
}

export function guarded(root, command, args) {
  const chrome = noBrowser();
  const result = spawnSync(command, args, {
    cwd: root,
    stdio: 'inherit',
    env: { ...env, CHROME_PATH: chrome, SLICC_CDP_PORTS: PORTS },
  });
  rmSync(dirname(chrome), { recursive: true, force: true });
  return result.status ?? 1;
}

export function cover(root = ROOT) {
  const linked = link(root);
  console.error(
    `browser-free: linked ${linked.length} changed browser-free test files into ${LINKS}`
  );
  return guarded(root, 'npx', ['--no-install', 'slicc-unit-cover']);
}

if (argv[1] === fileURLToPath(import.meta.url)) {
  const [mode, ...names] = argv.slice(2);
  if (mode === '--list') {
    for (const file of browserFree()) console.log(file);
  } else if (mode === '--why') {
    for (const file of tests()) console.log(`${file}: ${browser(ROOT, file) ?? 'browser-free'}`);
  } else if (mode === '--cover') {
    exit(cover());
  } else {
    exit(run(ROOT, mode === undefined ? [] : [mode, ...names]));
  }
}
