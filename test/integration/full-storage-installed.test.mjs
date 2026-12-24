import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createNodeKernel } from '@ai-ecoverse/slicc-kernel/node';
import { fullStorage } from '../../src/seed/full.js';
import { addCone } from '../../src/seed/users.js';
import { usable } from '../../src/sw/offline.js';
import { opfsReader } from '../../src/sw/opfs.js';
import {
  call,
  DEPLOYMENT,
  neighbor,
  profile,
  run,
  shared,
  TARGET,
  text,
  v1,
  v2,
} from './installer-receipt-fixture.mjs';

const KERNEL = '@ai-ecoverse/slicc-kernel';
const PAGE = { from: DEPLOYMENT, to: 'os/', source: 'os', files: ['index.html', 'start.js'] };
const LOCK = [
  'packages:',
  '',
  ...[
    [KERNEL, '1.0.0', 'sha512-kernel'],
    ['neighbor-fixture', '1.0.0', neighbor.entry.integrity],
    ['receipt-fixture', '1.0.0', v1.entry.integrity],
  ].flatMap(([name, version, integrity]) => [
    `  '${name}@${version}':`,
    `    resolution: {integrity: ${integrity}}`,
    '',
  ]),
].join('\n');

const page = (version) => ({ 'index.html': `<p>${version}</p>`, 'start.js': `start(${version});` });
const OTHER = 'node_modules/unlisted-fixture';
const complete = (ledger) => usable({ ledger, read: opfsReader(), exact: true }).catch(() => false);

async function installed() {
  const ledger = await profile();
  shared.lock = LOCK;
  shared.served = page(1);
  await ledger.record(`node_modules/${KERNEL}`, [], 'sha512-kernel');
  assert.equal((await run(v1)).error, undefined);
  assert.equal((await call('install', PAGE)).error, undefined);
  assert.equal(await complete(ledger), true);
  return ledger;
}

test('when full storage stops a write of the page’s files, the version that is there counts as complete only if every file is still from it', async () => {
  const ledger = await installed();
  const first = await call('install', PAGE, ['write', 'os/index.html']);
  assert.ok(fullStorage(first));
  assert.equal(await complete(ledger), true);

  const same = await call('install', PAGE, ['write', 'os/start.js']);
  assert.ok(fullStorage(same));
  assert.equal(await complete(ledger), true, 'the same version was written again');

  shared.served = page(2);
  const middle = await call('install', PAGE, ['write', 'os/start.js']);
  assert.ok(fullStorage(middle));
  assert.deepEqual([text('os/index.html'), text('os/start.js')], ['<p>2</p>', 'start(1);']);
  assert.equal(await complete(ledger), false);
  assert.equal((await call('install', PAGE)).error, undefined);
  assert.equal(await complete(ledger), true);
});

test('when full storage stops the update of a package in the middle, the installed version doesn’t count as complete, also if every file kept its size', async () => {
  const ledger = await installed();
  const refused = ['write', `${TARGET}/package.json`];
  const stopped = await run(v2, refused, refused);
  assert.ok(fullStorage(stopped));
  assert.deepEqual(
    [text(`${TARGET}/package.json`), text(`${TARGET}/index.js`)],
    [v1.files['package.json'], v2.files['index.js']]
  );
  assert.equal(await usable({ ledger, read: opfsReader() }), true, 'the sizes are the same');
  assert.equal(await complete(ledger), false);
  shared.lock = LOCK.replace(v1.entry.integrity, v2.entry.integrity);
  assert.equal((await run(v2)).error, undefined);
  assert.equal(await complete(ledger), true);
  const [file] = (await ledger.files(TARGET)).filter(({ path }) => path.endsWith('/index.js'));
  await ledger.record(OTHER, [{ ...file, sha256: 'of another version' }], 'sha512-other');
  assert.equal(await complete(ledger), false, 'a package that the lockfile doesn’t name');
});

test('no other failed write, and no download that fails its check, counts as full storage', async () => {
  await installed();
  for (const name of ['NotAllowedError', 'InvalidStateError', 'UnknownError']) {
    const refused = ['write', `${TARGET}/index.js`, name];
    const failed = await run(v2, refused, refused);
    assert.deepEqual([failed.name, fullStorage(failed)], [name, null]);
  }
  await installed();
  const other = { ...v2, entry: { ...v2.entry, integrity: neighbor.entry.integrity } };
  const failed = await run(other);
  assert.match(failed.error, /integrity|match|hash/i);
  assert.equal(fullStorage(failed), null);
});

test('with full storage, the cone’s user counts as it is once it exists, and any other failure still counts', async (t) => {
  const kernel = await createNodeKernel({ users: 'enforce' });
  t.after(() => kernel.terminate());
  const failing = (code) => ({
    ...kernel,
    users: {
      ...kernel.users,
      add: async () => {
        throw Object.assign(new Error(`${code}: /home/cone`), { code });
      },
    },
  });
  await assert.rejects(addCone(failing('ENOSPC')), { code: 'ENOSPC' });
  const { uid, gid } = await addCone(kernel);
  const known = await addCone(failing('ENOSPC'));
  assert.deepEqual([known.name, known.uid, known.gid], ['cone', uid, gid]);
  await assert.rejects(addCone(failing('EIO')), { code: 'EIO' });
});
