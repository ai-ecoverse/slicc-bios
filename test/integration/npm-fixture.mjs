import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createNpm, LIVE_EXCEPTIONS } from '../../src/seed/packages.js';

export const REGISTRY = 'https://registry.npmjs.org/';

const SLSA = 'https://slsa.dev/provenance/v1';

const HOMESCOOP = 'ai-ecoverse/homescoop';

const LADDER = '.github/workflows/ladder-build.yml';

export const KERNEL = '@ai-ecoverse/slicc-kernel';

export const bundled = JSON.parse(
  await readFile(new URL('../../src/packages/optional/exceptions.json', import.meta.url), 'utf8')
);

export const integrityOf = (key) =>
  `sha512-${createHash('sha512').update(`tarball of ${key}`).digest('base64')}`;

const hexOf = (integrity) => Buffer.from(integrity.slice(7), 'base64').toString('hex');

export function fakeNpm(
  releases,
  { live = null, tags = {}, failing = new Set(), answers = new Map() } = {}
) {
  const asked = [];
  const byKey = new Map(releases.map((one) => [`${one.name}@${one.version}`, one]));
  const doc = (one) => ({
    name: one.name,
    version: one.version,
    description: one.description ?? `${one.name} for slicc`,
    ...(one.dependencies ? { dependencies: one.dependencies } : {}),
    ...(one.engines ? { engines: one.engines } : {}),
    ...(one.peerDependencies ? { peerDependencies: one.peerDependencies } : {}),
    ...(one.deprecated ? { deprecated: one.deprecated } : {}),
    slicc: { ...(one.slicc ?? {}), commands: one.commands ?? { [one.name.split('-').pop()]: {} } },
    dist: {
      integrity: one.served ?? integrityOf(`${one.name}@${one.version}`),
      unpackedSize: one.size ?? 1000,
      ...(one.provenance === false
        ? {}
        : {
            attestations: {
              url: `${REGISTRY}-/npm/v1/attestations/${one.name.replace('/', '%2f')}@${one.version}`,
              provenance: { predicateType: SLSA },
            },
          }),
    },
  });
  const statement = (one) => {
    const built = { repository: HOMESCOOP, path: LADDER, ref: 'refs/heads/main', ...one.built };
    const subject = one.subject ?? integrityOf(`${one.name}@${one.version}`);
    return {
      _type: 'https://in-toto.io/Statement/v1',
      subject: [
        {
          name: `pkg:npm/${one.name.replace('@', '%40')}@${one.version}`,
          digest: { sha512: hexOf(subject) },
        },
      ],
      predicateType: SLSA,
      predicate: {
        buildDefinition: {
          externalParameters: {
            workflow: { ...built, repository: `https://github.com/${built.repository}` },
          },
        },
      },
    };
  };
  const respond = (body, status = 200) =>
    new Response(body === null ? 'not found' : JSON.stringify(body), {
      status: body === null ? 404 : status,
    });
  const fetcher = async (url, init = {}) => {
    asked.push({ url, accept: init.headers?.accept ?? null });
    if (failing.has(url)) throw new TypeError('Failed to fetch');
    const answer = answers.get(url)?.shift();
    if (answer instanceof Error) throw answer;
    if (answer) return new Response('{}', { status: answer });
    if (url === LIVE_EXCEPTIONS) return live ? respond(live) : respond({}, 503);
    const path = decodeURIComponent(new URL(url).pathname).slice(1);
    const attested = path.match(/^-\/npm\/v1\/attestations\/(.+)$/);
    if (attested) {
      const one = byKey.get(attested[1]);
      if (!one) return respond(null);
      const payload = Buffer.from(JSON.stringify(statement(one))).toString('base64');
      return respond({
        attestations: [{ predicateType: SLSA, bundle: { dsseEnvelope: { payload } } }],
      });
    }
    const named = releases.filter((one) => path === one.name || path.startsWith(`${one.name}/`));
    if (!named.length) return respond(null);
    const { name } = named[0];
    const rest = path.slice(name.length + 1);
    if (!rest) {
      const versions = Object.fromEntries(named.map((one) => [one.version, doc(one)]));
      const latest = named.findLast((one) => !one.notLatest)?.version;
      return respond({ name, 'dist-tags': { latest, ...tags[name] }, versions });
    }
    if (rest === 'latest') {
      const one = named.findLast((release) => !release.notLatest);
      return respond(doc(one));
    }
    const one = byKey.get(`${name}@${rest}`);
    return respond(one ? doc(one) : null);
  };
  return { fetcher, asked };
}

export const CDP_RELEASE = {
  repository: 'ai-ecoverse/slicc-cdp',
  path: '.github/workflows/release.yml',
};

export const GIT = { name: '@ai-ecoverse/wasm-git', version: '2.56.0-18' };

export const BASH = { name: '@ai-ecoverse/wasm-bash', version: '5.3.0-19' };

export const base = new Map([
  [`${BASH.name}@${BASH.version}`, integrityOf(`${BASH.name}@${BASH.version}`)],
  ['left-pad@1.3.0', integrityOf('left-pad@1.3.0')],
]);

export const have = { [KERNEL]: '1.129.0' };

export function gate(releases, options = {}) {
  const npm = fakeNpm(releases, options);
  const sources = {
    '@ai-ecoverse/slicc-cdp': {
      repo: 'ai-ecoverse/slicc-cdp',
      workflow: ['.github/workflows/release.yml', '.github/workflows/ci.yml'],
    },
    '@ai-ecoverse/sliccy-browser': {
      repo: 'ai-ecoverse/slicc-cdp',
      workflow: '.github/workflows/publish-sliccy-browser.yml',
    },
    ...options.sources,
  };
  return {
    ...npm,
    npm: createNpm({ base, sources, bundled, have, fetcher: npm.fetcher, sleep: options.sleep }),
  };
}

export const lockOf = (...keys) =>
  new Map(keys.map((key) => (Array.isArray(key) ? key : [key, integrityOf(key)])));

export const key = ({ name, version }) => `${name}@${version}`;

export const OPTIONAL = new URL('../../src/packages/optional/', import.meta.url);

export const CLI = { repository: 'ai-ecoverse/slicc-cli', path: '.github/workflows/release.yml' };

export const PUBLISHERS = {
  '@ai-ecoverse/slicc-jsh': {
    id: 'node',
    versions: ['0.52.1', '0.52.2'],
    built: { repository: 'ai-ecoverse/slicc-jsh', path: '.github/workflows/release.yml' },
  },
  '@ai-ecoverse/mcpcat': {
    id: 'mcpcat',
    versions: ['0.18.0', '0.18.1'],
    built: { repository: 'ai-ecoverse/mcpcat', path: '.github/workflows/release.yml' },
  },
  '@ai-ecoverse/wasi-slicc': { id: 'slicc', versions: ['1.47.1', '1.47.2'], built: CLI },
  '@ai-ecoverse/sliccy-browser': {
    id: 'jsh-browser',
    versions: ['0.1.40', '0.1.41'],
    built: {
      repository: 'ai-ecoverse/slicc-cdp',
      path: '.github/workflows/publish-sliccy-browser.yml',
    },
  },
};

export const CDP = { name: '@ai-ecoverse/slicc-cdp', version: '1.30.30', built: CDP_RELEASE };
