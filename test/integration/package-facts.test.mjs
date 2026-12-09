import assert from 'node:assert/strict';
import { test } from 'node:test';
import { describePackage, failedPackage, PACKAGE_PROBE, packageFacts } from './bios.mjs';

const SECRET = 'fixture-credential-2372';
const URL_SEEN = `https://registry.npmjs.org/@ai-ecoverse/wasi-slicc/-/wasi-slicc-1.85.0.tgz?token=${SECRET}`;
const PATH_SEEN = '/home/.local/share/pnpm/global/v11/1-18e3eeaa79636f00-0/node_modules';
const GLOBAL = '.../pnpm/global/v11/1-18e3eeaa79636f00-0';
const late = new Error('Timed out after 5000 ms waiting for a truthy result');

function tab(rows) {
  return {
    probes: [],
    async within(ms, fn, ...args) {
      this.probes.push({ ms, fn, args });
      if (rows instanceof Error) throw rows;
      globalThis.document = {
        querySelector: (selector) =>
          selector === 'slicc-app' ? { model: { updates: { packages: () => rows } } } : null,
      };
      try {
        return fn(...args);
      } finally {
        delete globalThis.document;
      }
    },
  };
}

const slicc = (log, version = null) => ({
  id: 'slicc',
  package: '@ai-ecoverse/wasi-slicc',
  state: 'failed',
  version,
  error: "Couldn't install slicc: pnpm stopped with an error, shown in the install log. Retry.",
  log,
});

function clean(said) {
  for (const leak of [SECRET, 'https://', 'registry', PATH_SEEN, 'node_modules', 'Tarball']) {
    assert.ok(!said.includes(leak), `${leak} reached the line: ${said}`);
  }
}

test('a failed install names pnpm’s code, counts and the system error from the row, and none of its log’s URLs, tokens or paths', async () => {
  const page = tab([
    { id: 'git', state: 'installed', version: '2.53.0', log: 'ERR_PNPM_ELSEWHERE' },
    slicc(
      [
        '@ai-ecoverse/wasi-slicc@1.85.0',
        `${GLOBAL} | Progress: resolved 1, reused 0, downloaded 0, added 0`,
        ` WARN  GET ${URL_SEEN} error (ECONNRESET). Will retry in 10 seconds. 2 retries left.`,
        `${GLOBAL} | Progress: resolved 1, reused 0, downloaded 1, added 0`,
        'Error: ERR_PNPM_TARBALL_HTTP_STATUS',
        '  × adding a new package',
        `  ╰─▶ Tarball server returned HTTP 404 for ${URL_SEEN} in ${PATH_SEEN}`,
        'Error: ERR_PNPM_TARBALL_HTTP_STATUS',
      ].join('\n')
    ),
  ]);
  const said = await failedPackage(page, 'slicc');
  assert.equal(
    said,
    'row failed; pnpm started; pnpm last counted resolved 1, reused 0, downloaded 1, added 0; pnpm codes ERR_PNPM_TARBALL_HTTP_STATUS; no pnpm exit status stated; error codes ECONNRESET; 1 WARN line; not listed as installed'
  );
  clean(said);
  assert.deepEqual(
    page.probes.map(({ ms, fn, args }) => ({ ms, fn, args })),
    [{ ms: PACKAGE_PROBE, fn: packageFacts, args: ['slicc'] }]
  );
});

test('a failure after pnpm finished says the package is listed as installed, and names no pnpm code it never printed', async () => {
  const said = await failedPackage(
    tab([
      slicc(
        [
          '@ai-ecoverse/wasi-slicc@1.85.0',
          `${GLOBAL} | Progress: resolved 1, reused 0, downloaded 1, added 1, done`,
          `unlinking slicc exited with 1 in ${PATH_SEEN}`,
        ].join('\n'),
        '1.85.0'
      ),
    ]),
    'slicc'
  );
  assert.equal(
    said,
    'row failed; pnpm started; pnpm last counted resolved 1, reused 0, downloaded 1, added 1, done; no pnpm error code; no pnpm exit status stated; no system error code; 0 WARN lines; listed as installed at 1.85.0'
  );
  clean(said);
});

test('a pnpm that exits with a status and nothing on stderr says so', async () => {
  const said = await failedPackage(
    tab([slicc('@ai-ecoverse/wasi-slicc@1.85.0\npnpm exited with 1')]),
    'slicc'
  );
  assert.equal(
    said,
    'row failed; pnpm started; no pnpm progress count; no pnpm error code; pnpm exited with 1; no system error code; 0 WARN lines; not listed as installed'
  );
});

test('a failure whose log never had pnpm’s header says pnpm showed no sign of starting', async () => {
  const said = await failedPackage(tab([slicc('the pnpm store stayed busy for 900 s')]), 'slicc');
  assert.equal(
    said,
    'row failed; no sign pnpm started; no pnpm progress count; no pnpm error code; no pnpm exit status stated; no system error code; 0 WARN lines; not listed as installed'
  );
  assert.equal(
    await failedPackage(tab([{ ...slicc(undefined), package: undefined }]), 'slicc'),
    'row failed; no sign pnpm started; no pnpm progress count; no pnpm error code; no pnpm exit status stated; no system error code; 0 WARN lines; not listed as installed'
  );
});

test('no row and no answer are said as such, within the probe’s bound', async () => {
  assert.equal(await failedPackage(tab([]), 'slicc'), 'the page lists no row for it');
  const page = tab(late);
  assert.equal(
    await failedPackage(page, 'slicc'),
    `unknown, the page did not answer within ${PACKAGE_PROBE / 1000} s`
  );
  assert.equal(page.probes[0].ms, PACKAGE_PROBE);
});

test('only known states, codes, counts and release-shaped versions reach the line, at most four codes of each kind', () => {
  const said = describePackage({
    row: true,
    state: `failed ${URL_SEEN}`,
    began: 'yes',
    counts: ['1', 0, 1, 0],
    done: 'yes',
    codes: [
      'ERR_PNPM_A',
      `ERR_PNPM_B ${URL_SEEN}`,
      'ERR_PNPM_C',
      SECRET,
      'ERR_PNPM_D',
      'ERR_PNPM_E',
      'ERR_PNPM_F',
      `ERR_PNPM_${'X'.repeat(49)}`,
    ],
    errnos: ['ECONNRESET', 'EVIL', URL_SEEN, 'ENOENT', 'EACCES', 'EPERM', 'ENOSPC'],
    exit: -1,
    warnings: 1.5,
    version: URL_SEEN,
  });
  assert.equal(
    said,
    'row in an unknown state; no sign pnpm started; no pnpm progress count; pnpm codes ERR_PNPM_A ERR_PNPM_C ERR_PNPM_D ERR_PNPM_E; no pnpm exit status stated; error codes ECONNRESET ENOENT EACCES EPERM; WARN lines unknown; listed with an unreadable version'
  );
  clean(said);
  assert.equal(
    describePackage({ row: true, state: 'failed', codes: 'ERR_PNPM_A', errnos: null, version: 7 }),
    'row failed; no sign pnpm started; no pnpm progress count; no pnpm error code; no pnpm exit status stated; no system error code; WARN lines unknown; listed with an unreadable version'
  );
});
