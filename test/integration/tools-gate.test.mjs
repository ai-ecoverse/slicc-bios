import assert from 'node:assert/strict';
import { test } from 'node:test';
import { download } from '../../node_modules/@ai-ecoverse/slicc-shared-web/harness/cdn.mjs';
import { boot } from './bios.mjs';
import { fakeRelease } from './fake-npm.mjs';
import { shoot } from './shots.mjs';
import {
  act,
  chrome,
  JQ,
  jqRow,
  listed,
  prepare,
  registry,
  rows,
  TOOLS,
  versionOf,
} from './tools-fixture.mjs';

const HOMESCOOP = 'https://github.com/ai-ecoverse/homescoop';

const at = (path) => `https://registry.npmjs.org${path}`;

const latestOf = async (name) =>
  JSON.parse((await download(at(`/${name}/latest`))).toString()).version;

const both = (name) => [at(`/${name}`), at(`/${name.replace('/', '%2F')}`)];

test('seven judges every package pnpm resolved for the tools before pnpm downloads any of them: each tool’s version doc is asked for before its tarball', {
  timeout: 20 * 60 * 1000,
}, async (t) => {
  const page = await chrome.page(t);
  prepare();
  registry.asked.length = 0;
  await boot(page);
  const asked = [...registry.asked];
  const order = [];
  for (const name of Object.keys(listed)) {
    const version = await versionOf(page, `${TOOLS}/${name}`);
    assert.ok(version, `${name} is installed`);
    const short = name.split('/').pop();
    const judged = asked.indexOf(
      `https://registry.npmjs.org/${name}/${encodeURIComponent(version)}`
    );
    const fetched = asked.indexOf(`https://registry.npmjs.org/${name}/-/${short}-${version}.tgz`);
    order.push(`${short}@${version} doc ${judged} tarball ${fetched}`);
    if (fetched >= 0) assert.ok(judged >= 0 && judged < fetched, order.at(-1));
  }
  assert.ok(
    order.some((line) => !/tarball -1$/.test(line)),
    `pnpm downloaded the tools through the page: ${order.join(', ')}`
  );
  assert.deepEqual(page.errors, []);
});

test('a lock entry the gate refuses keeps its tool out, even another version of a listed tool reached as a dependency: sed’s new release needs a jq with no build record, so sed isn’t installed, neither tarball is fetched, and the other tools are', {
  timeout: 20 * 60 * 1000,
}, async (t) => {
  const SED = '@ai-ecoverse/wasm-sed';
  const page = await chrome.page(t);
  prepare();
  const [realJq, realSed] = await Promise.all([latestOf(JQ), latestOf(SED)]);
  const loose = await fakeRelease({
    name: JQ,
    from: realJq,
    version: '1.8.2-99',
    repository: HOMESCOOP,
  });
  loose.provenance = false;
  const needing = await fakeRelease({
    name: SED,
    from: realSed,
    version: '4.10.0-99',
    repository: HOMESCOOP,
    dependencies: { [JQ]: '^1.8.2-99' },
  });
  needing.workflow = { ref: 'refs/heads/main', path: '.github/workflows/publish.yml' };
  const tarballs = [at(`/${SED}/-/wasm-sed-4.10.0-99.tgz`), at(`/${JQ}/-/wasm-jq-1.8.2-99.tgz`)];
  const sedDoc = await needing.serve(at(`/${SED}/latest`));
  for (const url of both(SED)) registry.docs.set(url, await needing.serve(at(`/${SED}`)));
  registry.docs.set(at(`/${SED}/latest`), sedDoc);
  registry.docs.set(at(`/${SED}/4.10.0-99`), sedDoc);
  registry.docs.set(tarballs[0], await needing.serve(tarballs[0]));
  registry.docs.set(
    at(`/-/npm/v1/attestations/${SED.replace('/', '%2f')}@4.10.0-99`),
    await needing.serve(at(`/-/npm/v1/attestations/${SED}@4.10.0-99`))
  );
  const jqAll = JSON.parse(await loose.serve(at(`/${JQ}`)));
  jqAll['dist-tags'].latest = realJq;
  for (const url of both(JQ)) registry.docs.set(url, JSON.stringify(jqAll));
  registry.docs.set(at(`/${JQ}/1.8.2-99`), await loose.serve(at(`/${JQ}/latest`)));
  registry.docs.set(tarballs[1], await loose.serve(tarballs[1]));
  registry.asked.length = 0;
  await boot(page);
  const all = await rows(page);
  const sed = all.find((row) => row.name === SED);
  assert.equal(sed.state, 'failed', JSON.stringify(sed));
  assert.match(sed.error ?? '', /wasm-jq 1\.8\.2-99/, JSON.stringify(sed));
  assert.equal(await versionOf(page, `${TOOLS}/${SED}`), null, 'sed stays out');
  assert.equal(await versionOf(page, `${TOOLS}/${JQ}`), realJq, 'jq is the one seven chose');
  assert.deepEqual(
    registry.asked.filter((url) => tarballs.includes(url)),
    [],
    'neither the refused jq nor the sed that needs it is downloaded'
  );
  const others = all.filter((row) => row.name !== SED && listed[row.name]?.first);
  assert.ok(
    others.every((row) => row.state === 'installed'),
    `the other first tools install: ${JSON.stringify(others)}`
  );
  for (const name of ['@ai-ecoverse/wasm-xz', '@ai-ecoverse/wasm-tree']) {
    const row = all.find((one) => one.name === name);
    assert.equal(
      row?.state,
      'installed',
      `${name}, whose peers name sed, still installs: ${JSON.stringify(row)}`
    );
    assert.equal(await versionOf(page, `${TOOLS}/${name}`), await latestOf(name), name);
  }
  assert.deepEqual(page.errors, []);
});

test('a refused lock entry of a tool outside the batch blocks the install: with the installed tar withdrawn, gzip’s update isn’t downloaded and gzip keeps its version', {
  timeout: 20 * 60 * 1000,
}, async (t) => {
  const GZIP = '@ai-ecoverse/wasm-gzip';
  const TAR = '@ai-ecoverse/wasm-tar';
  const page = await chrome.page(t);
  prepare();
  const all = JSON.parse((await download(at(`/${GZIP}`))).toString());
  const latest = all['dist-tags'].latest;
  const versions = Object.keys(all.versions);
  const older = versions[versions.indexOf(latest) - 1];
  assert.ok(older, `gzip has a release before ${latest}`);
  registry.latest.set(GZIP, older);
  await boot(page);
  assert.equal(await versionOf(page, `${TOOLS}/${GZIP}`), older);
  const tar = await versionOf(page, `${TOOLS}/${TAR}`);
  assert.ok(tar, 'tar is installed');
  registry.latest.delete(GZIP);
  registry.docs.set(
    'https://raw.githubusercontent.com/ai-ecoverse/homescoop/main/certification-exceptions.json',
    JSON.stringify({
      schema: 1,
      entries: [
        { package: TAR, versions: [tar], verdict: 'fail', issue: 'https://example.test/1' },
      ],
    })
  );
  registry.asked.length = 0;
  const result = await act(page, 'tools:gzip', 'retry');
  const gzip = (await rows(page)).find((row) => row.name === GZIP);
  assert.notEqual(result, 'ok', JSON.stringify(gzip));
  assert.equal(gzip.state, 'failed', JSON.stringify(gzip));
  assert.equal(await versionOf(page, `${TOOLS}/${GZIP}`), older, 'gzip keeps its version');
  const log = await page.evaluate(
    () =>
      document
        .querySelector('slicc-app')
        .model.updates.packages()
        .find((row) => row.id === 'tools:gzip')?.log ?? ''
  );
  assert.match(log, new RegExp(`wasm-tar@${tar.replace(/\./g, '\\.')} fails the checks`), log);
  assert.deepEqual(
    registry.asked.filter((url) => url === at(`/${GZIP}/-/wasm-gzip-${latest}.tgz`)),
    [],
    'gzip’s update is never downloaded'
  );
  assert.deepEqual(page.errors, []);
});

test('seven never takes a tool back to an older npm latest, and a newer release that fails the gate leaves the installed one in place', {
  timeout: 25 * 60 * 1000,
}, async (t) => {
  const page = await chrome.page(t);
  prepare();
  await page.init('() => { globalThis.sliccKernelDebug = true; }');
  await boot(page);
  const first = await versionOf(page, `${TOOLS}/${JQ}`);
  assert.match(first ?? '', /^1\.8\.2-\d+$/);

  registry.latest.set(JQ, '1.8.2-3');
  assert.equal(await act(page, 'tools:jq', 'retry'), 'ok');
  assert.equal(await versionOf(page, `${TOOLS}/${JQ}`), first, 'no downgrade');
  assert.equal((await jqRow(page)).version, first);

  registry.latest.delete(JQ);
  const forged = await fakeRelease({
    name: JQ,
    from: first,
    version: '1.8.2-99',
    repository: 'https://github.com/ai-ecoverse/homescoop',
  });
  const at = (path) => `https://registry.npmjs.org${path}`;
  const latest = await forged.serve(at(`/${JQ}/latest`));
  registry.docs.set(at(`/${JQ}`), await forged.serve(at(`/${JQ}`)));
  registry.docs.set(at(`/${JQ}/latest`), latest);
  registry.docs.set(at(`/${JQ}/1.8.2-99`), latest);
  registry.docs.set(
    at(`/${JQ}/-/wasm-jq-1.8.2-99.tgz`),
    await forged.serve(at(`/${JQ}/-/wasm-jq-1.8.2-99.tgz`))
  );
  registry.docs.set(
    at(`/-/npm/v1/attestations/${JQ.replace('/', '%2f')}@1.8.2-99`),
    await forged.serve(at(`/-/npm/v1/attestations/${JQ}@1.8.2-99`))
  );
  assert.equal(await act(page, 'tools:jq', 'retry'), 'ok');
  const row = await jqRow(page);
  assert.equal(row.version, first, JSON.stringify(row));
  assert.equal(row.newer?.version, '1.8.2-99', JSON.stringify(row));
  assert.equal(row.newer.reason, "it didn't come from SLICC's own build");
  assert.equal(await versionOf(page, `${TOOLS}/${JQ}`), first, 'the refused release stays out');
  await shoot(page, 'tools-newer', { show: 'updates', target: '[data-id="tools:jq"]' });
  assert.deepEqual(page.errors, []);
});
