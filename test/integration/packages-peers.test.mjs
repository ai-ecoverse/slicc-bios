import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { download } from '../../node_modules/@ai-ecoverse/slicc-shared-web/harness/cdn.mjs';
import { ready } from './bios.mjs';
import {
  act,
  chrome,
  doc,
  GIT,
  offer,
  packageItems,
  REGISTRY,
  registry,
  state,
} from './packages-fixture.mjs';
import { runAs } from './run-as.mjs';

const BASH = '@ai-ecoverse/wasm-bash';
const SED = '@ai-ecoverse/wasm-sed';
const PLACEHOLDER = '0.0.0';
const [OLD, NEW] = ['2.55.1-1', '2.56.1-1'];
const HOMES = { root: '/usr/local/share/pnpm', cone: '/home/cone/.local/share/pnpm' };
const PINS = JSON.parse(
  await readFile(new URL('../../src/packages/package.json', import.meta.url), 'utf8')
).dependencies;

async function serve(name, change) {
  const packument = JSON.parse(await download(`${REGISTRY}${name}`));
  change(packument);
  for (const path of [name, name.replace('/', '%2f'), name.replace('/', '%2F')])
    registry.docs.set(`${REGISTRY}${path}`, JSON.stringify(packument));
}

async function releasedToday(name) {
  await serve(name, ({ 'dist-tags': tags, versions, time }) => {
    assert.ok(versions[PLACEHOLDER], `${name} has a ${PLACEHOLDER} on npm`);
    const now = new Date().toISOString();
    time[tags.latest] = now;
    time.modified = now;
    for (const [version, release] of Object.entries(versions)) {
      delete release.deprecated;
      if (version !== tags.latest && version !== PLACEHOLDER) release.deprecated = 'Please update.';
    }
  });
}

async function allDeprecated(name) {
  await serve(name, ({ versions }) => {
    assert.ok(versions[PLACEHOLDER], `${name} has a ${PLACEHOLDER} on npm`);
    for (const [version, release] of Object.entries(versions)) {
      delete release.deprecated;
      if (version !== PLACEHOLDER) release.deprecated = 'Please update.';
    }
  });
}

async function offerGit(version) {
  offer({ [GIT]: version });
  const { deprecated, ...release } = await doc(GIT, version);
  for (const at of ['latest', version])
    registry.docs.set(`${REGISTRY}${GIT}/${at}`, JSON.stringify(release));
}

async function sh(page, line, user = 'root') {
  await page.until(() => typeof globalThis.sliccKernelClient === 'function');
  return page.evaluate(
    async ([line, options]) => {
      globalThis.peersClient ??= await globalThis.sliccKernelClient();
      const { status, stdout, stderr } = await globalThis.peersClient.run(
        ['bash', '-c', line],
        options
      );
      return `${stdout ?? ''}${stderr ?? ''}status=${status}`;
    },
    [line, runAs(user)]
  );
}

async function start(page) {
  await page.init('() => { globalThis.sliccKernelDebug = true; }');
  await page.goto('/#users=enforce');
  await ready(page, ['slicc:/home# ']);
}

const row = async (page) => (await packageItems(page)).find(({ id }) => id === 'git');

async function change(page, action, version) {
  const said = await act(page, 'git', action);
  const found = await row(page);
  assert.equal(said, 'ok', JSON.stringify(found));
  assert.deepEqual([found.state, found.version], ['installed', version], JSON.stringify(found));
}

async function onlyGit(page, user, version) {
  const locks = await sh(
    page,
    `cat ${HOMES[user]}/global/v11/*/pnpm-lock.yaml | grep -oE "^  '@ai-ecoverse/[^(]+'" | sort -u`
  );
  assert.equal(locks, `  '${GIT}@${version}'\nstatus=0`);
}

async function hookRuns(page, user) {
  const said = await sh(
    page,
    `d=$(mktemp -d) && cd "$d" && git init -q && printf '#!/bin/sh\\necho "$BASH_VERSION" | sed "s/^/hook in bash /"\\n' > .git/hooks/pre-commit && chmod +x .git/hooks/pre-commit && git -c user.name=t -c user.email=t@example.com commit -q --allow-empty -m one && git log --format=%s`,
    user
  );
  const bash = PINS[BASH].split('-')[0].replaceAll('.', '\\.');
  assert.match(said, new RegExp(`^hook in bash ${bash}\\b`, 'm'), said);
  assert.match(said, /^one$/m, said);
  assert.match(said, /status=0$/, said);
}

test('with bash and sed released today, every older version deprecated and 0.0.0 still on npm, git installs and updates from its row, runs a hook in SLICC’s own bash and sed, and brings no second copy of either', {
  timeout: 15 * 60 * 1000,
}, async (t) => {
  const page = await chrome.page(t);
  await offerGit(OLD);
  await releasedToday(BASH);
  await releasedToday(SED);
  await start(page);
  await state(page, 'git', 'available');
  await change(page, 'install', OLD);
  await onlyGit(page, 'root', OLD);

  await offerGit(NEW);
  await releasedToday(BASH);
  await releasedToday(SED);
  await page.reload();
  await ready(page, ['slicc:/home# ']);
  await state(page, 'git', 'outdated');
  await change(page, 'update', NEW);
  await onlyGit(page, 'root', NEW);
  await hookRuns(page, 'root');
  assert.deepEqual(page.errors, []);
});

test('with every bash and sed but 0.0.0 deprecated, the git a cone installed with pnpm updates from its row as the cone, and uses SLICC’s own bash and sed', {
  timeout: 15 * 60 * 1000,
}, async (t) => {
  const page = await chrome.page(t);
  await offerGit(NEW);
  await allDeprecated(BASH);
  await allDeprecated(SED);
  await start(page);
  await state(page, 'git', 'available');
  const added = await sh(page, `pnpm add -g ${GIT}@${OLD} 2>&1`, 'cone');
  assert.match(added, /status=0$/, added);
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await state(page, 'git', 'outdated');
  await change(page, 'update', NEW);
  await onlyGit(page, 'cone', NEW);
  await hookRuns(page, 'cone');
  assert.deepEqual(page.errors, []);
});
