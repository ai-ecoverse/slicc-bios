import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readlink,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { OS_RELEASE, osRelease, ownVersion } from '../../edge/release.mjs';
import {
  dmiOf,
  ETC_OS_RELEASE,
  firmware,
  OS_RELEASE as INSTALLED,
  LINK,
  linkOsRelease,
  osFields,
} from '../../src/seed/firmware.js';

const { version } = JSON.parse(await readFile(new URL('../../package.json', import.meta.url)));
const DAY = new Date('2026-12-17T23:59:59Z');

test('publishing makes seed/os-release from package.json: NAME=SLICC, its version, the commit as BUILD_ID and the day as SLICC_BIOS_DATE', () => {
  assert.equal(OS_RELEASE, 'seed/os-release');
  assert.equal(
    osRelease({ version: '3.4.1', date: DAY, build: '0123abcd' }),
    [
      'NAME=SLICC',
      'ID=slicc',
      'VERSION_ID=3.4.1',
      'VERSION="3.4.1"',
      'PRETTY_NAME="SLICC 3.4.1"',
      'BUILD_ID=0123abcd',
      'HOME_URL="https://www.sliccy.com/"',
      'BUG_REPORT_URL="https://github.com/ai-ecoverse/slicc-bios/issues"',
      'SLICC_BIOS_DATE=2026-12-17',
      '',
    ].join('\n')
  );
  assert.equal(ownVersion(), version);
  assert.match(
    osRelease({ build: '' }),
    new RegExp(`^VERSION_ID=${version.replaceAll('.', '\\.')}$`, 'm')
  );
  for (const build of [undefined, '', 'has space', 'x'.repeat(65)]) {
    assert.doesNotMatch(
      osRelease({ version: '1.0.0', date: DAY, build }),
      /BUILD_ID/,
      String(build)
    );
  }
  assert.throws(() => osRelease({ version: 'v1', date: DAY }), /not a version: "v1"/);
  assert.throws(() => osRelease({ version: '1.0.0', date: new Date('soon') }), /not a date/);
});

test('publishing refuses a package.json without a version it can name', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'os-release-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  for (const manifest of [{}, { version: 'latest' }, { version: 3 }]) {
    const file = join(dir, 'package.json');
    await writeFile(file, JSON.stringify(manifest));
    assert.throws(
      () => ownVersion(pathToFileURL(file)),
      /package\.json has no version os-release can name/
    );
  }
});

test('the BIOS reads its DMI fields from the os-release it installed: ai-ecoverse, the version, the day as MM/DD/YYYY, major.minor, SLICC', async () => {
  assert.equal(INSTALLED, 'opt/slicc/os-release');
  assert.equal(ETC_OS_RELEASE, '/etc/os-release');
  const text = osRelease({ version: '3.14.1-beta.2', date: DAY, build: 'abc' });
  assert.deepEqual(dmiOf(text), {
    bios_vendor: 'ai-ecoverse',
    bios_version: '3.14.1-beta.2',
    bios_date: '12/17/2026',
    bios_release: '3.14',
    sys_vendor: 'ai-ecoverse',
    product_name: 'SLICC',
  });
  assert.deepEqual(osFields('# a comment\nA=\'one\'\nB="two"\n  C=three  \nlower=x\n'), {
    A: 'one',
    B: 'two',
    C: 'three',
  });
  assert.equal(dmiOf('VERSION_ID=1.2.3\n').bios_date, undefined);
  assert.deepEqual(dmiOf('NAME=SLICC\n'), {});
  assert.deepEqual(dmiOf('VERSION_ID=latest\n'), {});
  const read = (found) => async (root, path) => {
    assert.deepEqual([root, path], ['root', INSTALLED]);
    return found;
  };
  assert.deepEqual(await firmware('root', read(text)), { dmi: dmiOf(text) });
  assert.deepEqual(await firmware('root', read(null)), {});
  assert.deepEqual(await firmware('root', read('NAME=SLICC\n')), {});
});

test('the BIOS links /etc/os-release to the installed file as root, and says why when it can’t', async () => {
  const runs = [];
  const kernel = (answer) => ({
    run: async (argv, options) => {
      runs.push([argv, options]);
      return answer;
    },
  });
  await linkOsRelease(kernel({ status: 0, stderr: '' }));
  assert.deepEqual(runs.at(-1), [
    ['bash', '-c', LINK, 'os-release', '/opt/slicc/os-release', '/etc/os-release'],
    { cwd: '/' },
  ]);
  await assert.rejects(
    linkOsRelease(kernel({ status: 1, stderr: 'ln: denied\n' })),
    /^Error: \/etc\/os-release: ln: denied$/
  );
  await assert.rejects(
    linkOsRelease(kernel({ status: 2, stderr: '' })),
    /^Error: \/etc\/os-release: exited with 2$/
  );
});

test('the link script makes /etc/os-release a link to the installed file only when nothing is at /etc/os-release, and only once the file is installed', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'os-release-link-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const target = join(dir, 'opt/slicc/os-release');
  const link = join(dir, 'etc/os-release');
  const linked = () => spawnSync('bash', ['-c', LINK, 'os-release', target, link]).status;
  assert.equal(linked(), 0);
  await assert.rejects(lstat(link), { code: 'ENOENT' });
  await mkdir(join(dir, 'opt/slicc'), { recursive: true });
  await writeFile(target, 'NAME=SLICC\n');
  assert.equal(linked(), 0);
  assert.equal(await readlink(link), target);
  assert.equal(linked(), 0);
  assert.equal(await readlink(link), target);
  await rm(link);
  await writeFile(link, 'NAME=Admin\n');
  assert.equal(linked(), 0);
  assert.equal(await readFile(link, 'utf8'), 'NAME=Admin\n');
  await rm(link);
  await symlink(join(dir, 'nowhere'), link);
  assert.equal(linked(), 0);
  assert.equal(await readlink(link), join(dir, 'nowhere'));
});
