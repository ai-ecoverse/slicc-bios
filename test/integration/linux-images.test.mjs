import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createPackages, HOMESCOOP } from '../../src/seed/packages.js';
import { eventually } from './bios.mjs';
import { gate, integrityOf } from './npm-fixture.mjs';

const LINUX = '@ai-ecoverse/slicc-linux';
const KERNEL = '@ai-ecoverse/wasm-unkernel';
const DEBIAN = '@ai-ecoverse/slicc-debian';
const HOME = 'opt/slicc/runtimes';
const BUILDS = { old: { abi: 4, base: 'base-old' }, new: { abi: 7, base: 'base-new' } };
const FROM = { repository: 'ai-ecoverse/slicc-linux', path: '.github/workflows/ci.yml' };

const linux = (version, pin, extra = {}) => ({
  name: LINUX,
  version,
  built: FROM,
  dependencies: { [KERNEL]: pin },
  slicc: { runtime: { id: 'linux' } },
  ...extra,
});
const kernel = (version, built) => ({ name: KERNEL, version, slicc: { unkernel: built } });
const debian = (version, built, extra = {}) => ({
  name: DEBIAN,
  version,
  slicc: { rootfs: { distro: 'debian', ...built } },
  ...extra,
});

const PLACEHOLDER = debian('0.0.0-stage', undefined);
const K4 = kernel('0.2.0-1', BUILDS.old);
const K7 = kernel('0.3.0-1', BUILDS.new);
const L4 = linux('1.0.0', K4.version);
const L7 = linux('1.1.0', K7.version);
const D4 = debian('0.2.0-1', BUILDS.old);
const D7 = debian('0.3.0-1', BUILDS.new);
const EVERY = [K4, K7, L4, L7, PLACEHOLDER, D4, D7];

function memory(files) {
  const under = (prefix) => {
    const found = new Map();
    for (const path of Object.keys(files)) {
      if (!path.startsWith(prefix)) continue;
      const [name, ...rest] = path.slice(prefix.length).split('/');
      found.set(name, rest.length ? 'directory' : 'file');
    }
    return found;
  };
  const dir = (prefix) => {
    const handles = () =>
      [...under(prefix)].map(([name, kind]) =>
        kind === 'directory' ? { ...dir(`${prefix}${name}/`), name } : { kind, name }
      );
    return {
      kind: 'directory',
      async getDirectoryHandle(name, { create } = {}) {
        if (!create && under(prefix).get(name) !== 'directory')
          throw new DOMException(name, 'NotFoundError');
        return dir(`${prefix}${name}/`);
      },
      async getFileHandle(name, { create } = {}) {
        const path = `${prefix}${name}`;
        if (!(path in files) && !create) throw new DOMException(name, 'NotFoundError');
        return {
          getFile: async () => ({ text: async () => files[path] }),
          createWritable: async () => ({
            write: async (data) => {
              files[path] = String(data);
            },
            close: async () => {},
          }),
        };
      },
      async removeEntry(name) {
        for (const path of Object.keys(files))
          if (path === `${prefix}${name}` || path.startsWith(`${prefix}${name}/`))
            delete files[path];
      },
      async *values() {
        yield* handles();
      },
      async *entries() {
        for (const handle of handles()) yield [handle.name, handle];
      },
    };
  };
  return dir('');
}

function fakePnpm(files, releases) {
  const state = { installs: [], breaks: false, broken: null };
  const docOf = (name, version) =>
    releases.find((one) => one.name === name && one.version === version);
  const resolved = () => {
    const wanted = Object.entries(JSON.parse(files[`${HOME}/package.json`]).dependencies);
    const found = wanted.map(([name, version]) => docOf(name, version));
    for (const { dependencies = {} } of [...found])
      for (const [name, version] of Object.entries(dependencies)) found.push(docOf(name, version));
    return found;
  };
  const place = ({ name, version, slicc, dependencies }) => {
    files[`${HOME}/node_modules/${name}/package.json`] = JSON.stringify({
      name,
      version,
      slicc,
      dependencies,
    });
  };
  state.sync = () => {
    for (const path of Object.keys(files))
      if (path.startsWith(`${HOME}/node_modules/`)) delete files[path];
    for (const one of resolved()) place(one);
  };
  state.run = async (argv) => {
    if (argv.includes('--lockfile-only')) {
      const rows = resolved().map(
        ({ name, version }) =>
          `  '${name}@${version}':\n    resolution: {integrity: ${integrityOf(`${name}@${version}`)}}\n`
      );
      files[`${HOME}/pnpm-lock.yaml`] =
        `lockfileVersion: '9.0'\n\npackages:\n\n${rows.join('\n')}\nsnapshots:\n`;
    } else if (argv.includes('--frozen-lockfile')) {
      state.installs.push(JSON.parse(files[`${HOME}/package.json`]).dependencies);
      if (state.breaks) {
        state.breaks = false;
        place(resolved().find(({ name }) => name === LINUX));
        state.broken = { ...files };
        return { status: 1, stderr: '' };
      }
      state.sync();
    }
    return { status: 0, stderr: '' };
  };
  return state;
}

async function bench(releases, installed = []) {
  const files = {};
  const known = [...new Set([...releases, ...EVERY, ...installed])];
  const pnpm = fakePnpm(files, known);
  if (installed.length) {
    files[`${HOME}/package.json`] = JSON.stringify({
      dependencies: Object.fromEntries(installed.map(({ name, version }) => [name, version])),
    });
    await pnpm.run(['--lockfile-only']);
    pnpm.sync();
  }
  const published = [...releases];
  const { npm } = gate(published, {
    sources: {
      [LINUX]: { repo: FROM.repository, workflow: FROM.path },
      [DEBIAN]: HOMESCOOP,
    },
  });
  const entry = (id, name, label, requires = []) => ({
    id,
    package: name,
    label,
    kind: 'runtime',
    requires,
    offered: null,
  });
  const packages = createPackages({
    catalog: {
      entries: [
        entry('linux', LINUX, 'Linux'),
        entry('debian', DEBIAN, 'Debian Linux root image', ['linux']),
      ],
      npm,
    },
    root: memory(files),
    kernel: { run: pnpm.run },
    ask: async () => true,
    emit: () => {},
  });
  await packages.refresh();
  const row = (id) => {
    const { version, offered, newer, withheld, actions } = packages
      .list()
      .find((one) => one.id === id);
    return {
      version,
      offered,
      ...(newer ? { newer } : {}),
      ...(withheld ? { withheld } : {}),
      actions,
    };
  };
  const versions = () => [row('linux').version, row('debian').version];
  return { packages, pnpm, row, versions, files };
}

const UPDATE = ['update', 'remove'];
const FIRST = {
  version: D7.version,
  reason: 'it needs a newer Linux: update Linux first',
};
const WAITS = { version: L7.version, reason: 'no slicc-debian release fits it yet' };

test('an image newer than the installed Linux kernel isn’t offered: its row stays at the newest one that fits and says to update Linux first', async () => {
  const { row, packages, versions } = await bench(
    [K4, L4, PLACEHOLDER, debian('0.1.0-1', BUILDS.old), D4, D7],
    [L4]
  );
  assert.deepEqual(row('debian'), {
    version: null,
    offered: D4.version,
    newer: FIRST,
    actions: ['install'],
  });
  await packages.act('debian', 'install');
  assert.deepEqual(versions(), [L4.version, D4.version]);
  await eventually(() =>
    assert.deepEqual(row('debian'), {
      version: D4.version,
      offered: D4.version,
      newer: FIRST,
      actions: ['remove'],
    })
  );
});

test('the walk-back stops after 20 older images that don’t fit, and never lands on a placeholder', async () => {
  const newer = (count) =>
    Array.from({ length: count }, (_, n) => debian(`0.3.0-${n + 1}`, BUILDS.new));
  const far = await bench([K4, L4, PLACEHOLDER, D4, ...newer(20)], [L4]);
  assert.equal(far.row('debian').offered, D4.version);
  const past = await bench([K4, L4, PLACEHOLDER, D4, ...newer(21)], [L4]);
  assert.equal(past.row('debian').offered, null);
  const none = await bench([K4, L4, PLACEHOLDER, D7], [L4]);
  assert.deepEqual(none.row('debian'), {
    version: null,
    offered: null,
    withheld: FIRST.reason,
    actions: [],
  });
});

test('without Linux installed, the image has to fit the kernel that the offered Linux pins', async () => {
  const behind = await bench([K4, L4, D4, D7]);
  assert.deepEqual(behind.row('debian'), {
    version: null,
    offered: D4.version,
    newer: { version: D7.version, reason: "it needs a newer Linux, which isn't offered yet" },
    actions: ['install'],
  });
  await behind.packages.act('debian', 'install');
  assert.deepEqual(behind.versions(), [L4.version, D4.version]);
  const level = await bench([K4, K7, L4, L7, D4, D7]);
  assert.equal(level.row('debian').offered, D7.version);
});

test('Update on Linux changes Linux and the installed image in one pnpm install', async () => {
  const { row, packages, pnpm, versions } = await bench(EVERY, [L4, D4]);
  assert.deepEqual(row('linux'), {
    version: L4.version,
    offered: L7.version,
    actions: UPDATE,
  });
  await packages.act('linux', 'update');
  assert.deepEqual(pnpm.installs, [{ [DEBIAN]: D7.version, [LINUX]: L7.version }]);
  assert.deepEqual(versions(), [L7.version, D7.version]);
  await eventually(() =>
    assert.deepEqual(row('debian'), {
      version: D7.version,
      offered: D7.version,
      actions: ['remove'],
    })
  );
});

test('an Update on Linux that breaks off halfway puts Linux and the image back', async () => {
  const { packages, pnpm, versions, files } = await bench(EVERY, [L4, D4]);
  const before = { ...files };
  pnpm.breaks = true;
  await assert.rejects(packages.act('linux', 'update'), /Couldn't update Linux/);
  const manifest = `${HOME}/node_modules/${LINUX}/package.json`;
  assert.equal(JSON.parse(pnpm.broken[manifest]).version, L7.version, 'the new Linux was in place');
  assert.deepEqual(versions(), [L4.version, D4.version]);
  for (const path of Object.keys(before).filter((one) => one.includes('/node_modules/')))
    assert.equal(files[path], before[path], path);
});

test('Linux isn’t updated while no image fits its new kernel, and the row says so; without the image it is', async () => {
  const { row, packages } = await bench([K4, K7, L4, L7, D4], [L4, D4]);
  assert.deepEqual(row('linux'), {
    version: L4.version,
    offered: L4.version,
    newer: WAITS,
    actions: ['remove'],
  });
  await packages.act('debian', 'remove');
  await eventually(() =>
    assert.deepEqual(row('linux'), { version: L4.version, offered: L7.version, actions: UPDATE })
  );
});

test('a Linux update that keeps the kernel leaves an image that fits it alone', async () => {
  const next = linux('1.0.1', K4.version);
  const { packages, versions } = await bench([K4, L4, next, D4, D7], [L4, D4]);
  await packages.act('linux', 'update');
  assert.deepEqual(versions(), [next.version, D4.version]);
});

test('an image and a Linux that don’t fit each other are put right by one Update, on whichever side has a release that fits', async () => {
  const older = await bench([K4, L4, D4, D7], [L4, D7]);
  assert.deepEqual(older.row('debian'), {
    version: D7.version,
    offered: D4.version,
    newer: FIRST,
    actions: UPDATE,
  });
  assert.deepEqual(older.row('linux').actions, ['remove']);
  await older.packages.act('debian', 'update');
  assert.deepEqual(older.versions(), [L4.version, D4.version]);

  const newer = await bench(EVERY, [L4, D7]);
  assert.deepEqual(newer.row('linux').actions, UPDATE);
  await newer.packages.act('linux', 'update');
  assert.deepEqual(newer.versions(), [L7.version, D7.version]);

  const image = await bench(EVERY, [L7, D4]);
  assert.deepEqual(image.row('debian').actions, UPDATE);
  await image.packages.act('debian', 'update');
  assert.deepEqual(image.versions(), [L7.version, D7.version]);

  const back = await bench([K4, K7, L4, L7, D4], [L7, D4]);
  assert.deepEqual(back.row('linux'), {
    version: L7.version,
    offered: L4.version,
    newer: WAITS,
    actions: UPDATE,
  });
  await back.packages.act('linux', 'update');
  assert.deepEqual(back.versions(), [L4.version, D4.version]);
});

test('a kernel or an image that doesn’t say what it’s built for blocks nothing', async () => {
  const blank = kernel('0.2.0-2', { abi: 4 });
  const mute = linux('1.0.0', blank.version);
  const unread = await bench([blank, mute, D4, D7], [mute]);
  assert.equal(unread.row('debian').offered, D7.version);
  assert.equal(unread.row('debian').newer, undefined);
  const plain = debian('0.4.0-1', undefined);
  const silent = await bench([K4, L4, D4, plain], [L4, D4]);
  assert.equal(silent.row('debian').offered, plain.version);
  assert.deepEqual(silent.row('debian').actions, UPDATE);
});
