import assert from 'node:assert/strict';
import { test } from 'node:test';
import { addPackage, GUEST, guestKernel, NO_LISTS, SPEC } from './security-guest-user-fixture.mjs';

const KEY = '0123456789';
const NAME = `dream-${KEY}`;
const OTHER = 'dream-9876543210';
const DREAM = { name: NAME, homeMode: 0o700, umask: 0o002 };
const WORK = { user: NAME, agentId: `dream:${KEY}` };
const HOME = `/home/${NAME}`;
const COPIES = '/var/lib/slicc/agent/dreams';
const NOTES = `${COPIES}/${KEY}/bundle`;
const PACKAGE = '/opt/user/node_modules/notes-tool';
const GONE = 'ENOENT ENOENT';
const FOUND = 'ok ok';

const TOOL = `export default async function (ctx) {
  const words = await ctx.fs.readFile('${PACKAGE}/words.txt');
  const note = await ctx.fs.readFile(ctx.cwd + '/index.md');
  await ctx.fs.writeFile(ctx.cwd + '/checked.md', words);
  await ctx.write(1, note);
  return 0;
}
`;

const each = (paths, value) => Object.fromEntries(paths.map((path) => [path, value]));
const open = (path, text = 'text', mode = 0o666) => [
  ['mkdir', path.replace(/\/[^/]+$/, '') || '/', { recursive: true }],
  ['writeFile', path, text],
  ['chmod', path, mode],
];

async function dreaming(t, options) {
  const made = await guestKernel(t, options);
  const { kernel, source, files, client, run } = made;
  for (const name of [NAME, OTHER]) await source.users.add({ ...DREAM, name });
  await source.users.add(SPEC);
  const { uid, gid } = (await kernel.users.list()).find(({ name }) => name === NAME);
  await files(
    ...open(`${NOTES}/index.md`, 'a note'),
    ['chown', `${COPIES}/${KEY}`, 0, gid],
    ['chmod', `${COPIES}/${KEY}`, 0o710],
    ['chown', NOTES, uid, gid],
    ...open(`${PACKAGE}/words.txt`, 'words'),
    ...open(`${PACKAGE}/tool.mjs`, TOOL),
    ...open(
      `${PACKAGE}/package.json`,
      JSON.stringify({ slicc: { commands: { 'notes-tool': { abi: 'js', module: 'tool.mjs' } } } })
    ),
    ...open('/usr/local/bin/mine', '#!/usr/bin/cat\n', 0o755)
  );
  await addPackage(kernel, 'wasm-coreutils', ['cat', 'mktemp', 'sort']);
  const said = async (dream, argv, more) => {
    const { status, stdout, stderr } = await run(dream, argv, { cwd: NOTES, ...more });
    assert.deepEqual([status, stderr], [0, ''], argv.join(' '));
    return stdout;
  };
  const seek = async (dream, ...paths) => {
    const { stdout } = await run(dream, ['seeks', '/', ...paths], { cwd: NOTES });
    const { said: found } = JSON.parse(stdout);
    return Object.fromEntries(paths.map((path) => [path, found[path].join()]));
  };
  return { ...made, said, seek, dreams: () => client(WORK) };
}

test('a dream’s programs find its own folder, its copy of the notes and the programs of SLICC and the owner, and nothing else that every user could read', async (t) => {
  const { files, dreams, seek, run } = await dreaming(t);
  const theirs = [`${HOME}/sources/MEMORY.md`, `${NOTES}/index.md`, `${PACKAGE}/words.txt`];
  theirs.push('/usr/local/bin/mine', '/usr/local/lib/mine/data', '/opt/slicc/os-release');
  theirs.push('/usr/local/share/pnpm/global/v11/a/node_modules/tool/index.js', '/etc/passwd');
  const others = ['/srv/x', '/tmp/x', '/run/x', '/dev/shm/x', '/root/x', '/mnt/x', '/team/x'];
  others.push('/home/cone/x', `/home/${OTHER}/x`, `/home/${GUEST}/x`, '/etc/app.conf', '/opt/x/y');
  others.push(`${COPIES}/x`, `${COPIES}/${KEY}-saved-1/x`, `${COPIES}/9876543210/bundle/x`);
  others.push('/var/lib/slicc/agent/copies/x', '/var/lib/slicc/agent/shared/x', '/opt/user/x');
  await files(
    ...[...theirs, ...others]
      .filter((path) => !['/etc/passwd', '/usr/local/bin/mine'].includes(path))
      .flatMap((path) => open(path)),
    ...[`${HOME}/sources`, '/root', '/home/cone', `/home/${OTHER}`, `/home/${GUEST}`].map(
      (path) => ['chmod', path, 0o755]
    ),
    ['chmod', '/mnt', 0o750],
    ['symlink', '/srv', `${NOTES}/linked`]
  );
  const dream = await dreams();
  others.push(`${NOTES}/linked/x`);
  assert.deepEqual(await seek(dream, ...theirs), each(theirs, FOUND));
  assert.deepEqual(await seek(dream, ...others), each(others, GONE));
  const { pid } = await dream.spawn(['stay'], { cwd: NOTES, env: { HOME } });
  const roots = [`/proc/${pid}/root/srv/x`, '/proc/self/root/srv/x'];
  assert.deepEqual(await seek(dream, ...roots), each(roots, GONE));
  assert.equal((await run(dream, ['cat', '/srv/x'], { cwd: NOTES })).status, 1);
});

for (const [what, without] of [
  ['a kernel with lists of folders', []],
  ['a kernel without them', NO_LISTS],
])
  test(`on ${what}, a dream works on its notes with the owner’s commands and temporary files, also while a folder is linked`, async (t) => {
    const { kernel, files, dreams, said, seek, rootClient } = await dreaming(t, { without });
    await files(['mkdir', '/mnt/laptop', { recursive: true }], ['chmod', '/mnt', 0o750]);
    await kernel.mount({ type: 'hostfs', source: 'laptop/docs', target: '/mnt/laptop' });
    const dream = await dreams();
    assert.equal(await said(dream, ['notes-tool']), 'a note');
    assert.equal(await rootClient.fs.readText(`${NOTES}/checked.md`), 'words');
    assert.equal(await said(dream, ['/usr/local/bin/mine']), '#!/usr/bin/cat\n');
    const lines = Array.from({ length: 40_000 }, (_, at) => `line ${40_000 - at}\n`).join('');
    const sorted = await said(dream, ['sort', '-n', '-k2', '-S', '64K'], { stdin: lines });
    assert.equal(sorted.slice(0, 14), 'line 1\nline 2\n');
    assert.equal(sorted.length, lines.length);
    const temporary = without.length ? '/tmp/' : `${HOME}/tmp/`;
    assert.ok((await said(dream, ['mktemp'])).startsWith(temporary));
    const linked = await seek(dream, '/mnt/laptop/a.txt');
    assert.doesNotMatch(linked['/mnt/laptop/a.txt'], /ok/);
  });

test('SLICC connects no dream without the list when the kernel has lists but doesn’t take it', async (t) => {
  const { kernel, source } = await dreaming(t);
  const { connect } = kernel;
  kernel.connect = async (options) => {
    if (options?.folders) throw Object.assign(new Error('no lists'), { code: 'ENOSYS' });
    assert.notEqual(options?.user, NAME);
    return connect(options);
  };
  await assert.rejects(source.connect(WORK), { code: 'ENOSYS' });
});
