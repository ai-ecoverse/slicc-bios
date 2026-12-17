import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join, posix } from 'node:path';
import { init, parse } from 'es-module-lexer';

await init;

const DIR = 'test/integration';
const MANIFEST = `${DIR}/compat.json`;
const FIXTURES = `${DIR}/fixtures`;
const EXTENSIONS = `${DIR}/real-extension.mjs`;
const SCOPE = '@ai-ecoverse/';
const DATE = /^\d{4}-\d{2}-\d{2}$/;

export const DETECTORS = {
  fixture:
    'a directory in test/integration/fixtures whose package.json pins an @ai-ecoverse release seven does not ship, named by the test or a module it imports (a fixtures/<prefix>${…} template counts when the test file names the rest as a string)',
  pins: 'a pins.json in the test’s own directory, which pins the releases every test there runs against',
  extension:
    'a released slicc-extension ZIP: a release(…) constant of real-extension.mjs that a module calling realExtension or stableExtension imports, or a version string in a test whose modules call stableExtension',
  tarball:
    'an npm tarball URL of an @ai-ecoverse release that neither seven nor this repository’s package.json ships, written out, or as a ${NAME.version} template whose module defines const NAME = { version: “…” }',
};
const SOURCES = {
  extension: 'github:ai-ecoverse/slicc-extension',
  npm: 'npm:',
};
const read = (root, path) => readFileSync(join(root, path), 'utf8');
const json = (root, path) => JSON.parse(read(root, path));
const short = (name) => name.slice(SCOPE.length);
const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const pinOf = (entry) =>
  entry.source === SOURCES.extension
    ? `slicc-extension ${entry.version}`
    : `${short(String(entry.source).slice(SOURCES.npm.length))} ${entry.version}`;
function tracked(root) {
  return execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8' })
    .split('\0')
    .filter((path) => path && existsSync(join(root, path)));
}

export function monthAfter(date) {
  const [year, month, day] = date.split('-').map(Number);
  const last = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  return new Date(Date.UTC(year, month, Math.min(day, last))).toISOString().slice(0, 10);
}

function shipped(root, files) {
  const ships = new Map();
  const add = (name, version) => {
    if (!name.startsWith(SCOPE) || typeof version !== 'string') return;
    if (!ships.has(name)) ships.set(name, new Set());
    ships.get(name).add(version);
  };
  const lock = 'src/packages/package-lock.json';
  if (files.includes(lock))
    for (const [path, { version }] of Object.entries(json(root, lock).packages ?? {}))
      add(path.split('node_modules/').at(-1), version);
  for (const path of files.filter((file) =>
    /^(src\/packages\/(.+\/)?)?package\.json$/.test(file)
  )) {
    const { dependencies = {}, devDependencies = {} } = json(root, path);
    for (const [name, version] of Object.entries({ ...dependencies, ...devDependencies }))
      add(name, version);
  }
  return ships;
}

function pinnedFixtures(root, files, ships) {
  const found = new Map();
  for (const path of files) {
    const [, name] = path.match(new RegExp(`^${FIXTURES}/([^/]+)/package\\.json$`)) ?? [];
    if (!name) continue;
    const pins = Object.entries(json(root, path).dependencies ?? {})
      .filter(([dep, version]) => dep.startsWith(SCOPE) && !ships.get(dep)?.has(version))
      .map(([dep, version]) => `${short(dep)} ${version}`);
    if (pins.length) found.set(name, pins);
  }
  return found;
}

function extensionReleases(root, files) {
  const names = new Map();
  if (!files.includes(EXTENSIONS)) return names;
  const source = read(root, EXTENSIONS);
  for (const [, name, version] of source.matchAll(
    /^export const (\w+) = release\(\s*'([^']+)',\s*'[0-9a-f]{64}'\s*\);$/gm
  ))
    names.set(name, [version]);
  for (const [, name, alias] of source.matchAll(/^export const (\w+) = (\w+);$/gm))
    if (names.has(alias)) names.set(name, names.get(alias));
  for (const [, name, list] of source.matchAll(/^export const (\w+) = \[([\w\s,]+)\];$/gm))
    names.set(
      name,
      list.split(',').flatMap((one) => names.get(one.trim()) ?? [])
    );
  return names;
}

function reach(root, file, modules) {
  const seen = new Set();
  const queue = [file];
  while (queue.length) {
    const at = queue.pop();
    if (seen.has(at) || !modules.has(at)) continue;
    seen.add(at);
    for (const { specifier, glob } of parse(read(root, at))[0])
      if (specifier?.startsWith('.') && !glob)
        queue.push(posix.normalize(posix.join(posix.dirname(at), specifier)));
  }
  return [...seen];
}

const strings = (source) => new Set([...source.matchAll(/(['"`])([^'"`\n]*)\1/g)].map((m) => m[2]));

const testsOf = (files) =>
  files.filter(
    (path) =>
      path.startsWith(`${DIR}/`) && !path.startsWith(`${FIXTURES}/`) && path.endsWith('.test.mjs')
  );
const modulesOf = (files) => new Set(files.filter((path) => /^test\/.+\.m?js$/.test(path)));

function fixtureUse(root, files = tracked(root)) {
  const dirs = [
    ...new Set(files.filter((path) => path.startsWith(`${FIXTURES}/`)).map((p) => p.split('/')[3])),
  ];
  const modules = modulesOf(files);
  const used = new Map();
  for (const test of testsOf(files)) {
    const own = strings(read(root, test));
    const found = new Map();
    for (const at of reach(root, test, modules))
      for (const [, name, template] of read(root, at).matchAll(/fixtures\/([\w.-]*)(\$\{)?/g))
        for (const dir of dirs)
          if (template ? dir.startsWith(name) && own.has(dir.slice(name.length)) : dir === name)
            if (!found.has(dir)) found.set(dir, at);
    if (found.size) used.set(test, found);
  }
  return used;
}

function detect(root, files = tracked(root)) {
  const ships = shipped(root, files);
  const fixtures = pinnedFixtures(root, files, ships);
  const releases = extensionReleases(root, files);
  const modules = modulesOf(files);
  const dirs = fixtureUse(root, files);
  const found = new Map();
  for (const test of testsOf(files)) {
    const own = strings(read(root, test));
    const uses = new Map();
    const use = (name, detector, at) =>
      uses.has(name) || uses.set(name, { use: name, detector, at });
    const pins = `${posix.dirname(test)}/pins.json`;
    if (posix.dirname(test) !== DIR && files.includes(pins))
      use(posix.relative(DIR, pins), 'pins', pins);
    for (const [dir, at] of dirs.get(test) ?? [])
      if (fixtures.has(dir)) use(`fixtures/${dir}`, 'fixture', at);
    for (const at of reach(root, test, modules)) {
      if (at === EXTENSIONS) continue;
      const source = read(root, at);
      for (const [, name, version] of source.matchAll(
        /registry\.npmjs\.org\/(@ai-ecoverse\/[\w.-]+)\/-\/[\w.-]+?-(\d+\.\d+\.\d+[\w.+-]*?)\.tgz/g
      ))
        if (!ships.get(name)?.has(version)) use(`${short(name)} ${version}`, 'tarball', at);
      for (const [, name, pin] of source.matchAll(
        /registry\.npmjs\.org\/(@ai-ecoverse\/[\w.-]+)\/-\/[\w.-]+?-\$\{(\w+)\.version\}\.tgz/g
      )) {
        const [, version] =
          source.match(new RegExp(`\\bconst ${pin} = \\{\\s*version: '([^']+)'`)) ?? [];
        if (version && !ships.get(name)?.has(version))
          use(`${short(name)} ${version}`, 'tarball', at);
      }
      if (!/\b(?:realExtension|stableExtension)\(/.test(source)) continue;
      for (const [, list] of source.matchAll(
        /import\s*\{([^}]*)\}\s*from\s*'[^']*real-extension\.mjs'/g
      ))
        for (const name of list.split(',').map((one) => one.trim().split(/\s+as\s+/)[0]))
          for (const version of releases.get(name) ?? [])
            use(`slicc-extension ${version}`, 'extension', at);
      if (/\bstableExtension\(/.test(source))
        for (const version of own)
          if (/^\d+\.\d+\.\d+$/.test(version)) use(`slicc-extension ${version}`, 'extension', at);
    }
    if (uses.size) found.set(test, [...uses.values()]);
  }
  return found;
}

function dated(where, entry, problems) {
  const bad = ['introduced', 'expires'].filter(
    (key) => !DATE.test(entry[key] ?? '') || Number.isNaN(Date.parse(entry[key]))
  );
  for (const key of bad)
    problems.push(`${where}: ${key} must be a YYYY-MM-DD date, got ${JSON.stringify(entry[key])}`);
  if (bad.length) return;
  if (entry.expires < entry.introduced)
    problems.push(`${where}: expires ${entry.expires} is before introduced ${entry.introduced}`);
  if (entry.expires > monthAfter(entry.introduced))
    problems.push(
      `${where}: expires ${entry.expires} is more than one month after introduced ${entry.introduced} (at most ${monthAfter(entry.introduced)})`
    );
}

export function check(root) {
  const files = tracked(root);
  const found = detect(root, files);
  const manifest = json(root, MANIFEST);
  const problems = [];
  const { compat = [], baselines = [], notCounted = [] } = manifest;
  const covered = new Map();
  const cover = (file, use) => {
    if (!covered.has(file)) covered.set(file, new Set());
    covered.get(file).add(use);
  };
  const seen = new Set();
  for (const entry of compat) {
    const where = `compat ${entry.file}`;
    const local = [];
    if (!files.includes(entry.file) || !entry.file.endsWith('.test.mjs'))
      local.push(`${where}: not a tracked .test.mjs file`);
    if (seen.has(entry.file)) local.push(`${where}: listed twice`);
    seen.add(entry.file);
    if (typeof entry.pinned !== 'string' || !entry.pinned)
      local.push(`${where}: pinned names no release`);
    if (
      !('guards' in entry) ||
      (entry.guards !== null && (typeof entry.guards !== 'string' || !entry.guards))
    )
      local.push(`${where}: guards must be null or say what today's releases still hit`);
    const detected = (found.get(entry.file) ?? []).map(({ use }) => use).sort();
    if (JSON.stringify([...(entry.uses ?? [])].sort()) !== JSON.stringify(detected))
      local.push(
        `${where}: uses ${JSON.stringify(entry.uses)} but the test uses ${JSON.stringify(detected)}`
      );
    dated(where, entry, local);
    problems.push(...local);
    for (const use of entry.uses ?? []) cover(entry.file, use);
  }
  const pins = new Map();
  for (const entry of baselines) {
    const where = `baseline ${entry.pinned}`;
    const local = [];
    if (
      entry.source !== SOURCES.extension &&
      !String(entry.source).startsWith(`${SOURCES.npm}${SCOPE}`)
    )
      local.push(`${where}: source must be ${SOURCES.extension} or npm:@ai-ecoverse/<name>`);
    if (entry.pinned !== pinOf(entry)) local.push(`${where}: pinned must be "${pinOf(entry)}"`);
    if (!/^[0-9a-f]{64}$/.test(entry.sha256 ?? '')) local.push(`${where}: sha256 is not a SHA-256`);
    if (!files.includes(entry.file) || !pair(entry).test(read(root, entry.file)))
      local.push(`${where}: ${entry.file} has no '${entry.version}' next to '${entry.sha256}'`);
    dated(where, entry, local);
    problems.push(...local);
    pins.set(entry.pinned, entry);
  }
  for (const entry of notCounted) {
    const where = `notCounted ${entry.file}`;
    if (typeof entry.why !== 'string' || !entry.why) problems.push(`${where}: why is empty`);
    const detected = new Set((found.get(entry.file) ?? []).map(({ use }) => use));
    for (const use of entry.uses ?? []) {
      if (!detected.has(use)) problems.push(`${where}: the test no longer uses ${use}`);
      cover(entry.file, use);
    }
  }
  const used = new Set();
  for (const [file, uses] of found) {
    for (const { use, detector, at } of uses) {
      if (pins.has(use)) used.add(use);
      if (covered.get(file)?.has(use) || pins.has(use)) continue;
      problems.push(
        `${file} uses ${use} (${detector}: ${DETECTORS[detector]}; found in ${at}) but ${MANIFEST} has no compat, baseline or notCounted entry for it`
      );
    }
  }
  for (const name of pins.keys())
    if (!used.has(name)) problems.push(`baseline ${name}: no test uses it any more`);
  return { problems, found };
}
function pair(entry, flags = '') {
  return new RegExp(
    `'${escape(entry.version)}'([^'\\n]{0,40}(?:\\n[^'\\n]{0,40})?)'${entry.sha256}'`,
    flags
  );
}
