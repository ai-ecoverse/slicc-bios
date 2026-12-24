import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { startPair } from './follow-guests-fixture.mjs';
import { helpers, invites, press, quoted } from './guest-files-fixture.mjs';

export const SITE = '/home/cone/site';

export const puts = (files) =>
  Object.entries(files).map(([path, text]) => {
    const folder = path.includes('/') ? `mkdir -p ${quoted(path.replace(/\/[^/]*$/, ''))} && ` : '';
    return `${folder}printf %s ${quoted(text)} > ${quoted(path)}`;
  });

export const COPIED = {
  'index.md': 'Welcome.\n',
  'notes/plan.md': 'Bake, wrap, sing.\n',
  'old.md': 'Not needed any more.\n',
  'start.sh': '#!/bin/sh\necho start\n',
};

export const SECRETS = { '.env': 'TOKEN=not-a-real-one\n', 'server.pem': 'not a real key\n' };

export const LEFT_OUT = {
  '.cache/seen.txt': 'cached\n',
  '.ssh/config': 'Host example\n',
  'node_modules/tool/index.js': 'installed\n',
  'other/.git/HEAD': 'ref: refs/heads/main\n',
  'other/read.md': 'Another repository.\n',
};

export const MAKE_SITE = [
  'umask 077',
  `mkdir -p ${SITE} && cd ${SITE}`,
  ...puts({ ...COPIED, ...SECRETS, ...LEFT_OUT }),
  'chmod 700 start.sh',
  'head -c 11000000 /dev/zero > film.bin',
  'ln -s index.md inside.md',
  'ln -s /etc/passwd outside.md',
].join('\n');

export const sha = (text) => createHash('sha256').update(text).digest('hex');

export const runs = (owner, command, user) =>
  owner.evaluate(
    (script, name) =>
      window.kernel(async (client) => {
        const as = name
          ? { user: name, tag: JSON.stringify({ kind: 'user', where: 'terminal:test' }) }
          : {};
        const ran = await client.run(['bash', '-c', script], { cwd: '/', ...as });
        if (ran.status) throw new Error(`${script}: ${ran.stderr}`);
        return ran.stdout;
      }),
    command,
    user
  );

export async function snapshot(owner, folder) {
  const said = await runs(
    owner,
    `cd ${quoted(folder)} && find . -type f -exec sha256sum {} + && echo && find . ! -type d -exec stat -c '%A %U %N' {} +`
  );
  const [sums, rows] = said.split('\n\n');
  const hashes = sums.split('\n').filter(Boolean);
  return {
    files: Object.fromEntries(hashes.map((line) => [line.slice(66), line.slice(0, 64)])),
    rights: rows.split('\n').filter(Boolean).sort(),
  };
}

export async function startShare(t, { make, init, made } = {}) {
  const pair = await startPair(t, { init });
  await pair.owner.evaluate(helpers);
  await runs(pair.owner, make, 'cone');
  await made?.(pair.owner);
  await invites(pair);
  await pair.guest.evaluate(helpers);
  return pair;
}

const shown = () => {
  const root = window.deep('slicc-guest-share')?.shadowRoot;
  if (!root) return null;
  const paths = (found) => [...found].map((row) => row.dataset.path ?? row.dataset.secret);
  const why = [...root.querySelectorAll('[data-why]')];
  return {
    ready: !!root.querySelector('[data-count], [data-error]'),
    count: Number(root.querySelector('[data-count]')?.dataset.count ?? -1),
    says: root.querySelector('[data-count]')?.textContent ?? '',
    left: Object.fromEntries(
      why.map((group) => [group.dataset.why, paths(group.querySelectorAll('li'))])
    ),
    ignored: Number(root.querySelector('[data-ignored]')?.dataset.ignored ?? 0),
    linked: !!root.querySelector('[data-fact="linked"]'),
    newer: [...root.querySelectorAll('[data-newer] li')].map((row) => [
      row.dataset.path,
      row.querySelector('[data-status]').dataset.status,
    ]),
    error: root.querySelector('[data-error]')?.textContent.trim() ?? '',
  };
};

export async function preview(owner) {
  await owner.within(120000, `() => (${shown})()?.ready`);
  const { ready: _ready, ...seen } = await owner.evaluate(shown);
  return seen;
}

export async function reveals(owner, selector) {
  await owner.until((found) => !!window.deep(found), selector);
  await owner.evaluate((found) => window.deep(found).scrollIntoView({ block: 'center' }), selector);
  await press(owner, selector);
}

export async function picks(owner, path, { without } = {}) {
  await owner.evaluate(() => document.querySelector('slicc-app').show('network'));
  await reveals(owner, '[data-action="share-folder"]');
  await owner
    .within(60000, (at) => !!window.deep(`.pick[data-path="${at}"]`), path)
    .catch(async (error) => {
      const offered = await owner.evaluate(() => window.words(window.deep('slicc-guest-share')));
      throw new Error(`${path} isn't offered: ${error.message}\nthe dialog says: ${offered}`);
    });
  if (without)
    assert.equal(
      await owner.evaluate((at) => !!window.deep(`.pick[data-path="${at}"]`), without),
      false,
      `${without} is offered`
    );
  await press(owner, `.pick[data-path="${path}"]`);
  return preview(owner);
}

export async function turnsOn(owner, path) {
  const control = `li[data-secret="${path}"] sp-switch`;
  await reveals(owner, control);
  await owner.until(
    (name) => window.deep('slicc-confirm')?.heading.includes(name),
    path.split('/').at(-1)
  );
  await confirms(owner);
  await owner.until((at) => window.deep(`li[data-secret="${at}"]`)?.dataset.on === 'true', path);
}

export async function confirms(owner) {
  await press(owner, 'sp-alert-dialog swc-button[data-action=""]');
  await owner.until(() => !window.deep('slicc-confirm'));
}

export async function sendsOrRefuses(owner) {
  await press(owner, '[data-action="share-send"]');
  const refused = await owner.within(60000, () =>
    window.deep('slicc-guest-share')
      ? window.deep('slicc-guest-share', '[data-error]') && 'refused'
      : 'sent'
  );
  if (refused === 'refused') await press(owner, '[data-action="share-back"]');
  await owner.evaluate(() => document.querySelector('slicc-app').show('guest-files'));
}

export async function sends(owner) {
  await press(owner, '[data-action="share-send"]');
  await owner.within(60000, () => !window.deep('slicc-guest-share'));
  await owner.evaluate(() => document.querySelector('slicc-app').show('guest-files'));
}

export const copyOf = (owner, path) =>
  owner.evaluate(
    (at) =>
      document
        .querySelector('slicc-app')
        .model.guestFolders.list()
        .find((folder) => folder.path === at) ?? null,
    path
  );

export async function copyIs(owner, path, state) {
  await owner
    .within(
      180000,
      (at, wanted) =>
        document
          .querySelector('slicc-app')
          .model.guestFolders.list()
          .find((folder) => folder.path === at)?.state === wanted,
      path,
      state
    )
    .catch(async (error) => {
      const seen = JSON.stringify(await copyOf(owner, path));
      throw new Error(`the copy of ${path} isn't ${state}, but ${seen}: ${error.message}`);
    });
  return copyOf(owner, path);
}

export async function changesAre(owner, path, wanted) {
  const text = JSON.stringify(wanted);
  await owner
    .within(
      60000,
      (at, expected) => {
        const folder = document
          .querySelector('slicc-app')
          .model.guestFolders.list()
          .find((one) => one.path === at);
        const seen = folder?.changes.map((one) => [
          one.path,
          one.status,
          one.blocked ?? (one.handle ? 'accept' : 'open'),
        ]);
        return JSON.stringify(seen) === expected;
      },
      path,
      text
    )
    .catch(async (error) => {
      const seen = JSON.stringify((await copyOf(owner, path))?.changes);
      throw new Error(`${path} should have the changes ${text}, but has ${seen}: ${error.message}`);
    });
}

export async function takesBack(owner) {
  await press(owner, '[data-action="take-back"]');
  await owner.until(() => window.deep('slicc-confirm')?.heading.startsWith('Take back the copy'));
  await confirms(owner);
}

export const inHome = async (owner, home) =>
  (await runs(owner, `ls -A ${quoted(home)}`)).split('\n').filter(Boolean);
