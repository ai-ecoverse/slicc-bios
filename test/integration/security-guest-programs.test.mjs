import assert from 'node:assert/strict';
import { test } from 'node:test';
import { addPackage, GUEST, guestKernel, SPEC, WORK } from './security-guest-user-fixture.mjs';

const HOME = `/home/${GUEST}`;
const TMP = `${HOME}/tmp`;
const VARIABLES = ['TMPDIR', 'TMP', 'TEMP'];
const KERNELS = {
  'a kernel that connects without a network': [],
  'an earlier kernel': ['connect-network-false'],
};
const DOCUMENT = 'x'.repeat(10_000);
const SCRIPTS = {
  'a login shell': [`printf '%s %s %s' ~ "$HOME" "$TMPDIR"`, `${HOME} ${HOME} ${TMP}`, ['-l']],
  'a here-document': ['cat <<END\nhere\nEND', 'here\n'],
  'a long here-document': [
    `IFS= read -r text <<END\n${DOCUMENT}\nEND\necho "\${#text}"`,
    `${DOCUMENT.length}\n`,
  ],
  'a here-string': ['cat <<< here', 'here\n'],
  'a process substitution': ['cat <(printf in) <(printf side)', 'inside'],
  mktemp: ['f=$(mktemp) && [ -f "$f" ] && echo "${f%/*}"', `${TMP}\n`],
  'mktemp -d': ['d=$(mktemp -d) && [ -d "$d" ] && echo "${d%/*}"', `${TMP}\n`],
  'sort with little memory': [
    'set -o pipefail; seq 4500 -1 1 | sort -n -S 1K > ~/sorted && head -n 1 ~/sorted && tail -n 1 ~/sorted',
    '1\n4500\n',
  ],
  'the guest’s name': ['id -un && ls -d ~', `${GUEST}\n${HOME}\n`],
};

async function working(t, options) {
  const made = await guestKernel(t, options);
  await made.seat();
  const { uid } = await made.source.users.add(SPEC);
  const tmp = async () => {
    const stat = await made.rootClient.fs.lstat(TMP);
    return [stat.isDirectory, stat.uid, stat.mode & 0o7777];
  };
  return { ...made, uid, tmp, own: [true, uid, 0o700] };
}

for (const [name, without] of Object.entries(KERNELS))
  test(`what a guest’s shell and tools need works in the guest’s own folder, with ${name}`, async (t) => {
    const { kernel, client, run } = await working(t, { without });
    for (const program of ['wasm-bash', 'wasm-coreutils']) await addPackage(kernel, program);
    const guest = await client(WORK);
    for (const [what, [script, wanted, options = []]] of Object.entries(SCRIPTS)) {
      const { status, stdout, stderr } = await run(guest, ['bash', ...options, '-c', script]);
      assert.deepEqual([status, stdout, stderr], [0, wanted, ''], what);
    }
  });

test('before each connection, SLICC sees to it that a guest’s own folder for temporary files is there and only the guest’s', async (t) => {
  const { client, rootClient, files, tmp, own, uid } = await working(t);
  const connect = async () => (await client(WORK)).close();
  await connect();
  assert.deepEqual(await tmp(), own);
  await rootClient.fs.writeFile(`${TMP}/kept`, 'text');
  await files(['chmod', TMP, 0o755]);
  await connect();
  assert.deepEqual(await tmp(), own);
  assert.equal(await rootClient.fs.readText(`${TMP}/kept`), 'text');
  await rootClient.fs.rm(TMP);
  await connect();
  assert.deepEqual(await tmp(), own);

  const others = {
    'a link': [
      ['mkdir', `${HOME}/other`, { mode: 0o755 }],
      ['chown', `${HOME}/other`, uid, uid],
      ['symlink', `${HOME}/other`, TMP],
    ],
    'a file': [
      ['writeFile', TMP, 'text'],
      ['chown', TMP, uid, uid],
    ],
    'a folder of root': [['mkdir', TMP, { mode: 0o700 }]],
  };
  for (const [what, calls] of Object.entries(others)) {
    await rootClient.fs.rm(TMP);
    await files(...calls);
    const message = `${TMP} isn't a folder of the guest's own. Remove it first.`;
    await assert.rejects(connect(), { code: 'ENOTSUP', message }, what);
  }
  assert.equal((await rootClient.fs.stat(`${HOME}/other`)).mode & 0o7777, 0o755);
  await rootClient.fs.rm(TMP);
  await connect();
  assert.deepEqual(await tmp(), own);
});

test('a guest’s programs put temporary files in the guest’s own folder, wherever a call says', async (t) => {
  const { client, run } = await working(t);
  const guest = await client(WORK);
  const variable = async (who, name, env) =>
    (await run(who, ['variable', name], env && { env })).stdout;
  const cone = await client({ user: 'cone', agentId: 'cone:cone' });
  for (const name of VARIABLES) {
    assert.equal(await variable(guest, name), TMP);
    for (const [asked, wanted] of [
      [`${HOME}/tmp/run`, `${HOME}/tmp/run`],
      [`${HOME}/build`, `${HOME}/build`],
      ['/tmp', TMP],
      ['', TMP],
      ['tmp', TMP],
      [`${HOME}-other`, TMP],
      [`${HOME}/../other`, TMP],
    ])
      assert.equal(await variable(guest, name, { [name]: asked }), wanted, asked);
    assert.equal(await variable(cone, name), 'unset');
    assert.equal(await variable(cone, name, { [name]: '/tmp' }), '/tmp');
  }
});
