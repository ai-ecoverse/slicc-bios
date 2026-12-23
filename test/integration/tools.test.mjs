import assert from 'node:assert/strict';
import { test } from 'node:test';
import { download } from '../../node_modules/@ai-ecoverse/slicc-shared-web/harness/cdn.mjs';
import { commandsOf } from '../../src/seed/packages.js';
import { boot, toolsSettled } from './bios.mjs';
import { shoot } from './shots.mjs';
import {
  act,
  CAP,
  chrome,
  JQ,
  jqRow,
  listed,
  prepare,
  registry,
  rows,
  sh,
  source,
  TOOLS,
  versionOf,
  WITHHELD,
} from './tools-fixture.mjs';

async function pinnedBefore(version) {
  const lock = JSON.parse(await source('package-lock.json'));
  const doc = JSON.parse(
    (await download(`https://registry.npmjs.org/${JQ}/${encodeURIComponent(version)}`)).toString()
  );
  lock.packages[''].dependencies[JQ] = version;
  lock.packages[`node_modules/${JQ}`] = {
    version,
    resolved: doc.dist.tarball,
    integrity: doc.dist.integrity,
  };
  return JSON.stringify(lock, null, 2);
}

const SHOWN = 8;

const CODE = /^(?:net::)?[A-Z][A-Za-z0-9_]{1,39}$/;

const bounded = (ms) => (ms > CAP ? `more than ${CAP} ms` : `${Math.max(0, Math.round(ms))} ms`);

const coded = (text) => (typeof text === 'string' && CODE.test(text) ? text : 'other');

function kindOf(url, name) {
  let path;
  try {
    const at = new URL(url);
    if (at.hostname !== 'registry.npmjs.org') return null;
    path = decodeURIComponent(at.pathname);
  } catch {
    return null;
  }
  if (path.startsWith(`/-/npm/v1/attestations/${name}@`)) return 'attestation';
  if (path === `/${name}`) return 'packument';
  if (!path.startsWith(`/${name}/`)) return null;
  const rest = path.slice(name.length + 2);
  if (rest === 'latest') return 'latest';
  if (/^-\/[^/]+\.tgz$/.test(rest)) return 'tarball';
  return /^[\w.+-]+$/.test(rest) ? 'version' : null;
}

function traced(kind, request) {
  const status = Number.isInteger(request.status) ? request.status : 'no status';
  const handed = request.paused ? '' : ', not handed to the harness';
  const head = `${kind} ${status}${handed}`;
  if (request.finished)
    return `${head}, finished after ${bounded(request.finished - request.sent)}`;
  if (!request.failed) return `${head}, still open`;
  const how = `${coded(request.error)}${request.canceled ? ' canceled' : ''}`;
  return `${head}, ${how} after ${bounded(request.failed - request.sent)}`;
}

async function lookups(page, row) {
  const seen = await page
    .evaluate((id) => {
      const found = document
        .querySelector('slicc-app')
        .model.updates.packages()
        .find((one) => one.id === id);
      return { unreachable: found?.registry === 'unreachable', withheld: found?.withheld ?? null };
    }, row.id)
    .catch(() => ({ unread: true }));
  const why = typeof seen.withheld === 'string' ? seen.withheld : '';
  const kind = WITHHELD.find(([, test]) => test.test(why))?.[0] ?? 'other';
  const lookup = seen.unread
    ? 'unreadable'
    : seen.unreachable
      ? 'unreachable'
      : seen.withheld
        ? `withheld (${kind})`
        : 'neither unreachable nor withheld';
  const all = page.trace?.requests();
  const mine = (all ?? []).map((one) => [kindOf(one.url, row.name), one]).filter(([at]) => at);
  const shown = mine.slice(-SHOWN).map(([at, one]) => traced(at, one));
  const asked = all
    ? `${shown.join('; ') || 'none'} (${mine.length} for this tool of ${all.length} traced)`
    : 'not traced';
  const missed = registry.upstream
    .map((one) => [kindOf(one.url, row.name), one])
    .filter(([at]) => at)
    .slice(-SHOWN)
    .map(([at, one]) => `${at} ${one.status ?? coded(one.code)} after ${bounded(one.ms)}`);
  return [
    '',
    `${row.id} npm lookup: ${lookup}`,
    `${row.id} requests: ${asked}`,
    `${row.id} upstream misses in the fake registry: ${missed.join('; ') || 'none'}`,
  ].join('\n');
}

test('a fresh profile gets every tool after boot, from npm, into /opt/slicc/tools and not /node_modules, and lists each one', {
  timeout: 20 * 60 * 1000,
}, async (t) => {
  const page = await chrome.page(t);
  prepare();
  await page.init('() => { globalThis.sliccKernelDebug = true; }');
  await boot(page);
  const found = await rows(page);
  assert.deepEqual(
    found.map((row) => row.name),
    Object.keys(listed),
    'one row per tool, in tools.json’s order'
  );
  for (const row of found) {
    const seen = row.state === 'installed' ? '' : await lookups(page, row);
    assert.equal(row.state, 'installed', `${JSON.stringify(row)}${seen}`);
    assert.ok(row.version, row.name);
    assert.deepEqual(row.notes, [
      'SLICC installs it after boot, at the newest version that passes its checks.',
    ]);
  }
  t.diagnostic(
    `tools: ${found.map((row) => `${row.name.split('/').at(-1)} ${row.version} (offered ${row.offered})`).join(', ')}`
  );
  const ran = await sh(
    page,
    'jq --version && rg --version | head -1 && curl --version | head -1 && sed --version | head -1'
  );
  assert.equal(ran.code, '0', ran.out);
  const where = await sh(
    page,
    `test -e ${TOOLS}/${JQ}/package.json && test ! -e /node_modules/${JQ} && test -e /node_modules/@ai-ecoverse/wasm-bash/package.json && echo split`
  );
  assert.equal(where.out, 'split');
  const shipped = new Map();
  for (const name of Object.keys(listed)) {
    const { out } = await sh(page, `cat ${TOOLS}/${name}/package.json`);
    shipped.set(name, commandsOf(JSON.parse(out)));
  }
  const every = new Set([...shipped.values()].flat());
  for (const [name, { commands = [] }] of Object.entries(listed)) {
    const has = shipped.get(name);
    const added = has.filter((command) => !commands.includes(command));
    const gone = commands.filter((command) => !has.includes(command));
    if (added.length || gone.length)
      t.diagnostic(
        `tools.json is behind ${name}: it lacks ${added.join(', ') || 'nothing'} and still lists ${gone.join(', ') || 'nothing'}`
      );
    assert.deepEqual(
      gone.filter((command) => !every.has(command)),
      [],
      `tools.json lists commands for ${name} that no tool has`
    );
  }
  await shoot(page, 'tools-installed', { show: 'updates', target: '[data-id="tools:grep"]' });
  assert.deepEqual(page.errors, []);
});

test('an old profile keeps its base-set copy of a tool until seven has installed the tool, so it works offline, and then removes the old copy', {
  timeout: 25 * 60 * 1000,
}, async (t) => {
  const page = await chrome.page(t);
  prepare();
  chrome.overrides.set('/packages/package-lock.json', await pinnedBefore('1.8.2-4'));
  chrome.overrides.set('/packages/tools.json', '{}\n');
  await page.init('() => { globalThis.sliccKernelDebug = true; }');
  await boot(page);
  assert.equal(await versionOf(page, `/node_modules/${JQ}`), '1.8.2-4');

  chrome.overrides.delete('/packages/package-lock.json');
  chrome.overrides.delete('/packages/tools.json');
  registry.down = true;
  await boot(page);
  const offline = await sh(page, `jq --version && test ! -e ${TOOLS}/${JQ} && echo old-copy`);
  assert.equal(offline.code, '0', offline.out);
  assert.match(offline.out, /old-copy/);
  assert.equal((await jqRow(page)).version, '1.8.2-4');

  registry.down = false;
  assert.equal(await act(page, 'tools:jq', 'retry'), 'ok');
  await toolsSettled(page);
  const moved = await sh(
    page,
    `jq --version && test -e ${TOOLS}/${JQ}/package.json && test ! -e /node_modules/${JQ} && echo moved`
  );
  assert.equal(moved.code, '0', moved.out);
  assert.match(moved.out, /moved/);
  assert.deepEqual(page.errors, []);
});

test('an old profile whose first replay can’t read tools.json keeps its base-set copy of every tool: nothing is pruned until seven knows which tools moved', {
  timeout: 25 * 60 * 1000,
}, async (t) => {
  const page = await chrome.page(t);
  prepare();
  chrome.overrides.set('/packages/package-lock.json', await pinnedBefore('1.8.2-4'));
  chrome.overrides.set('/packages/tools.json', '{}\n');
  await page.init('() => { globalThis.sliccKernelDebug = true; }');
  await boot(page);
  assert.equal(await versionOf(page, `/node_modules/${JQ}`), '1.8.2-4');

  chrome.overrides.delete('/packages/package-lock.json');
  chrome.overrides.set('/packages/tools.json', '{ not json');
  t.after(() => chrome.overrides.delete('/packages/tools.json'));
  await boot(page);
  const kept = await sh(page, `jq --version && test ! -e ${TOOLS}/${JQ} && echo old-copy`);
  assert.equal(kept.code, '0', kept.out);
  assert.match(kept.out, /old-copy/);
  assert.equal(await versionOf(page, `/node_modules/${JQ}`), '1.8.2-4');
  assert.deepEqual(page.errors, []);
});

test('a first-batch tool that fails changes its placeholder when its batch ends: while the second batch still installs, jq says SLICC couldn’t get it yet and less still says SLICC is installing it (#1086)', {
  timeout: 25 * 60 * 1000,
}, async (t) => {
  const page = await chrome.page(t);
  prepare();
  registry.tarballs = 404;
  registry.only = /\/wasm-jq-[^/]+\.tgz$/;
  registry.hold = /\/@ai-ecoverse\/wasm-less\/-\/wasm-less-[^/]+\.tgz$/;
  t.after(() => registry.reset());
  await page.init('() => { globalThis.sliccKernelDebug = true; }');
  await page.goto('/');
  const seen = await page.within(10 * 60 * 1000, () => {
    const rows = document.querySelector('slicc-app')?.model?.updates?.packages?.() ?? [];
    const state = (id) => rows.find((row) => row.id === id)?.state;
    window.toolsSeen = rows.map((row) => `${row.id} ${row.state}`).join(', ');
    return (
      state('tools:jq') === 'failed' &&
      state('tools:less') === 'installing' &&
      document.documentElement.dataset.tools === 'installing' &&
      window.toolsSeen
    );
  });
  const during = await sh(page, 'jq --version; echo "rc=$?"; less --version; echo "rc=$?"');
  assert.match(
    during.out,
    /^jq: SLICC couldn't get it yet; Install \/ Update shows why$/m,
    `${during.out}\n${seen}`
  );
  assert.doesNotMatch(during.out, /jq: SLICC is still installing/, during.out);
  assert.match(
    during.out,
    /^less: SLICC is still installing it; Install \/ Update shows its progress$/m,
    `the second batch keeps its placeholders: ${during.out}`
  );
  const first = (await rows(page)).filter((row) => listed[row.name].first);
  assert.deepEqual(
    first.filter((row) => row.state !== 'installed').map((row) => row.name),
    [JQ],
    `the quick 404 keeps only jq away: ${seen}`
  );
  assert.deepEqual(page.errors, []);
});
