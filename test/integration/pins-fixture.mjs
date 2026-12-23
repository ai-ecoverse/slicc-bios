import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';

const packages = new URL('../../src/packages/', import.meta.url);

export const read = async (path) => readFile(new URL(path, packages), 'utf8');

export const SHIPPED_AT_ROOT = ['@ai-ecoverse/slicc-spectrum', '@ai-ecoverse/slicc-browsers'];

function parts(version) {
  const [main, ...pre] = version.split('-');
  return [...main.split('.').map(Number), pre.length ? pre.join('-') : null];
}

function compare(a, b) {
  const x = parts(a);
  const y = parts(b);
  for (let i = 0; i < 3; i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) - (y[i] ?? 0);
  if (x[3] === y[3]) return 0;
  if (x[3] === null) return 1;
  if (y[3] === null) return -1;
  return x[3] < y[3] ? -1 : 1;
}

const caret = (clause) => {
  const match = /^\^(\d+)\.(\d+)\.(\d+)$/.exec(clause);
  if (!match) return [clause];
  const [, major, minor, patch] = match.map(Number);
  const upper =
    major > 0 ? `${major + 1}.0.0` : minor > 0 ? `0.${minor + 1}.0` : `0.0.${patch + 1}`;
  return [`>=${major}.${minor}.${patch}`, `<${upper}`];
};

export function satisfies(version, range) {
  return range
    .split('||')
    .map((alternative) =>
      alternative
        .trim()
        .split(/\s+/)
        .flatMap(caret)
        .every((clause) => {
          const match = /^(>=|<=|>|<|=)?(\d+(?:\.\d+){0,2}(?:-[\w.]+)?)$/.exec(clause);
          assert.ok(match, `unsupported range clause "${clause}" in "${range}"`);
          const [, op = '=', bound] = match;
          const d = compare(version, bound);
          return { '>=': d >= 0, '<=': d <= 0, '>': d > 0, '<': d < 0, '=': d === 0 }[op];
        })
    )
    .some(Boolean);
}

export function nestedCopies(lock) {
  const packages = lock.packages;
  const top = (name) => packages[`node_modules/${name}`];
  const found = [];
  for (const [path, entry] of Object.entries(packages)) {
    if (!path) continue;
    const owner = `${path.split('node_modules/').at(-1)}@${entry.version}`;
    const wants = { ...entry.dependencies, ...entry.peerDependencies };
    for (const [name, range] of Object.entries(wants)) {
      if (!name.startsWith('@ai-ecoverse/') || !top(name)) continue;
      const nested = packages[`${path}/node_modules/${name}`];
      if (nested)
        found.push(`${owner} nests ${name}@${nested.version} beside ${top(name).version}`);
      else if (range !== '*' && !satisfies(top(name).version, range))
        found.push(`${owner} wants ${name} ${range}, the base set has ${top(name).version}`);
    }
  }
  return found;
}

const GATED =
  /^@ai-ecoverse\/(slicc-kernel|slicc-audio|slicc-capture|slicc-cdp|slicc-clipboard|slicc-devices|slicc-jsh|mcpcat$|wasi-|wasix-|wasm-|py-)/;

export async function lockedGated() {
  const found = new Map();
  for (const file of ['package-lock.json']) {
    for (const [path, entry] of Object.entries(JSON.parse(await read(file)).packages)) {
      const name = path.split('node_modules/').at(-1);
      if (path && GATED.test(name)) found.set(`${name}@${entry.version}`, [file, entry.integrity]);
    }
  }
  const projects = (await readdir(new URL('optional/projects/', packages)).catch(() => [])).map(
    (id) => `optional/projects/${id}/pnpm-lock.yaml`
  );
  for (const file of [
    'pnpm-lock.yaml',
    'agent/pnpm-lock.yaml',
    'tailscale/pnpm-lock.yaml',
    ...projects,
  ]) {
    for (const [, name, version, integrity] of (await read(file)).matchAll(
      /^ {2}'?(@ai-ecoverse\/[^@'\s]+)@([^'(\s]+)'?:\n {4}resolution: \{integrity: ([^,}\s]+)/gm
    )) {
      if (GATED.test(name)) found.set(`${name}@${version}`, [file, integrity]);
    }
  }
  return found;
}

export const SERVED = new URL('../../src/', import.meta.url);

export const EXCEPTIONS = {
  repo: 'ai-ecoverse/homescoop',
  path: 'certification-exceptions.json',
  ref: '78d41d0ab6757deba5db295fffa6e3f358cd1a9e',
};

export const BUILDERS = {
  'slicc-kernel': 'slicc-kernel',
  'slicc-jsh': 'slicc-jsh',
  'slicc-cdp': 'slicc-cdp',
  'slicc-audio': 'slicc-audio',
  'slicc-capture': 'slicc-capture',
  'slicc-clipboard': 'slicc-clipboard',
  'slicc-devices': 'slicc-devices',
  mcpcat: 'mcpcat',
  'wasi-slicc': 'slicc-cli',
  'wasm-tailscale': 'wasm-tailscale',
};

export function builderOf(name) {
  const short = name.replace(/^@ai-ecoverse\//, '');
  return BUILDERS[short] ?? (/^(wasm|wasi|wasix|py)-/.test(short) ? 'homescoop' : null);
}

const NPM = {
  registry: 'https://registry.npmjs.org',
  limit: 90000,
  each: 20000,
  pause: 500,
};

async function askNpm(path, again, { registry, limit, each, pause } = NPM) {
  const url = `${registry}${path}`;
  const deadline = Date.now() + limit;
  for (let asked = 1; ; asked++) {
    let status;
    let seen;
    try {
      const signal = AbortSignal.timeout(Math.max(1, Math.min(each, deadline - Date.now())));
      const response = await fetch(url, { signal });
      status = response.status;
      seen = `answered ${status}`;
      if (status === 200) return { status, body: await response.json() };
    } catch (error) {
      if (error instanceof SyntaxError) throw error;
      status = undefined;
      seen = `gave no answer (${error.cause?.code ?? error.name})`;
    }
    const passing = status === undefined || status === 429 || status >= 500;
    if (!passing && !again.includes(status)) throw new Error(`${url} ${seen}`);
    const wait = Math.min(pause * 2 ** (asked - 1), 10000);
    if (Date.now() + wait >= deadline) {
      if (!passing) return { status };
      throw new Error(`${url} ${seen}, asked ${asked} times in ${limit} ms`);
    }
    await new Promise((resolve) => setTimeout(resolve, wait));
  }
}

async function provenanceOf(name, version, npm) {
  const path = `/-/npm/v1/attestations/${name.replace('/', '%2f')}@${encodeURIComponent(version)}`;
  const { body } = await askNpm(path, [404], npm);
  for (const attestation of body?.attestations ?? []) {
    if (!/slsa\.dev\/provenance/.test(attestation.predicateType ?? '')) continue;
    const statement = JSON.parse(
      Buffer.from(attestation.bundle.dsseEnvelope.payload, 'base64').toString('utf8')
    );
    const workflow = statement.predicate?.buildDefinition?.externalParameters?.workflow ?? {};
    return {
      repository: workflow.repository,
      path: workflow.path,
      ref: workflow.ref,
      subjects: (statement.subject ?? []).map((subject) => subject.digest?.sha512),
    };
  }
  return null;
}

async function deprecationOf(name, version, npm) {
  const path = `/${name.replace('/', '%2f')}/${encodeURIComponent(version)}`;
  return (await askNpm(path, [], npm)).body.deprecated ?? null;
}

export async function npmFaults({ name, version, integrity }, npm) {
  const repo = builderOf(name);
  if (!repo) return ['no repository is known to build it'];
  const faults = [];
  const built = await provenanceOf(name, version, npm);
  const hex = Buffer.from(integrity.replace(/^sha512-/, ''), 'base64').toString('hex');
  if (!built) faults.push('no npm provenance');
  else if (
    built.repository !== `https://github.com/ai-ecoverse/${repo}` ||
    built.ref !== 'refs/heads/main'
  )
    faults.push(
      `built by ${built.repository} ${built.path} at ${built.ref}, not ai-ecoverse/${repo} at main`
    );
  else if (!built.subjects.includes(hex))
    faults.push("the provenance names another tarball than the lockfile's");
  const deprecated = await deprecationOf(name, version, npm);
  if (deprecated) faults.push(`deprecated on npm: ${deprecated}`);
  return faults;
}
