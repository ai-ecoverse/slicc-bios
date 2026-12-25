import assert from 'node:assert/strict';
import { test } from 'node:test';
import { changeRuntimes, manifest, runtimeVersion } from '../../src/seed/runtime-project.js';
import { memory } from './memory-root.mjs';

const FOLDER = 'opt/slicc/runtimes';
const LIST = `${FOLDER}/package.json`;
const LOCK = `${FOLDER}/pnpm-lock.yaml`;
const LINUX = '@ai-ecoverse/slicc-linux';
const DEBIAN = '@ai-ecoverse/linux-debian';
const WINDOWS = '@ai-ecoverse/slicc-windows';
const UNKERNEL = '@ai-ecoverse/wasm-unkernel';
const HAVE = { [DEBIAN]: '13.2.0-1', [LINUX]: '1.4.0' };
const at = (name) => `${FOLDER}/node_modules/${name}/package.json`;

const lockOf = (deps) => {
  const rows = Object.entries(deps).map(
    ([name, version]) =>
      `      '${name}':\n        specifier: ${version}\n        version: ${version}\n`
  );
  const importer = rows.length ? `  .:\n    dependencies:\n${rows.join('')}` : '  .: {}\n';
  const rest = rows.length ? '\npackages:\n\nsnapshots:\n' : '';
  return `lockfileVersion: '9.0'\n\nsettings:\n  autoInstallPeers: false\n\nimporters:\n\n${importer}${rest}`;
};

function world(changes = {}) {
  const files = {
    [LIST]: manifest(HAVE),
    [LOCK]: lockOf(HAVE),
    [at(LINUX)]: JSON.stringify({
      name: LINUX,
      version: HAVE[LINUX],
      dependencies: { [UNKERNEL]: '6.19.0-2' },
    }),
    [at(DEBIAN)]: JSON.stringify({ name: DEBIAN, version: HAVE[DEBIAN] }),
    [at(UNKERNEL)]: JSON.stringify({ name: UNKERNEL, version: '6.19.0-2' }),
    ...changes,
  };
  for (const [path, body] of Object.entries(files)) if (body === null) delete files[path];
  const runs = [];
  const root = memory(files);
  const change = (set, gate) =>
    changeRuntimes({
      root,
      report: () => {},
      set,
      gate,
      kernel: {
        async run(argv) {
          if (argv.includes('pnpm')) runs.push(argv);
          return { status: 0, stdout: '', stderr: '' };
        },
      },
    });
  return { files, root, runs, change, list: () => JSON.parse(files[LIST]).dependencies };
}

const zeros = (text) => `${'\0'.repeat(text.length - 1)}\n`;
const whole = manifest(HAVE);
const BROKEN = {
  zeros: zeros(whole),
  'damaged JSON': whole.slice(0, -20),
  'JSON without a list': '{}\n',
};
const LOCKS = {
  'the lockfile': undefined,
  'the installed packages, without a lockfile': null,
  'the installed packages, with a lockfile of zeros': zeros(lockOf(HAVE)),
  'the installed packages, with a lockfile cut off': lockOf(HAVE).slice(0, 190),
};

for (const [how, body] of Object.entries(BROKEN))
  for (const [from, lock] of Object.entries(LOCKS))
    test(`a list of runtimes with ${how} is rebuilt from ${from}: an install and a removal keep the others`, async () => {
      const broken = { [LIST]: body, ...(lock === undefined ? {} : { [LOCK]: lock }) };
      const { root, change, list } = world(broken);
      assert.equal(await runtimeVersion(root, LINUX), HAVE[LINUX]);
      assert.equal(await runtimeVersion(root, UNKERNEL), null);
      await change({ [WINDOWS]: '2.0.0' });
      assert.deepEqual(list(), { ...HAVE, [WINDOWS]: '2.0.0' });

      const other = world(broken);
      await other.change({ [DEBIAN]: null });
      assert.deepEqual(other.list(), { [LINUX]: HAVE[LINUX] });
    });

test('when neither the list nor the lockfile nor every installed package can be read, nothing changes and the error says so', async () => {
  for (const [name, broken] of [
    ['a damaged package', { [at(DEBIAN)]: '{' }],
    ['no package', { [at(LINUX)]: null, [at(DEBIAN)]: null, [at(UNKERNEL)]: null }],
  ]) {
    const { files, root, runs, change } = world({ [LIST]: '{', [LOCK]: '\0\0', ...broken });
    const before = { ...files };
    await assert.rejects(change({ [WINDOWS]: '2.0.0' }), {
      plain:
        "SLICC can't read /opt/slicc/runtimes/package.json, its list of installed runtimes, or tell from the runtimes themselves which are installed. So it changed nothing. Retry later.",
    });
    assert.deepEqual([files, runs], [before, []], name);
    assert.equal(await runtimeVersion(root, LINUX), null);
  }
});

test('a missing list counts as empty, and so does a damaged one whose lockfile lists nothing', async () => {
  for (const broken of [{ [LIST]: null }, { [LIST]: '{', [LOCK]: lockOf({}) }]) {
    const { change, list } = world(broken);
    await change({ [WINDOWS]: '2.0.0' });
    assert.deepEqual(list(), { [WINDOWS]: '2.0.0' });
  }
});

test('an install the gate refuses leaves the rebuilt list, not the damaged one', async () => {
  const { change, list } = world({ [LIST]: '{' });
  assert.equal(await change({ [WINDOWS]: '2.0.0' }, async () => 'refused'), 'refused');
  assert.deepEqual(list(), HAVE);
});
