import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { env } from 'node:process';
import { test } from 'node:test';
import { gunzipSync } from 'node:zlib';
import { unpackTar } from 'modern-tar';
import { download } from '../../node_modules/@ai-ecoverse/slicc-shared-web/harness/cdn.mjs';
import { CANDIDATE, FILE, PACKAGE } from './candidate.mjs';
import { HERE, SCRIPT, said, WANTED } from './candidate-zone.mjs';
import { guestKernel, SPEC, WORK } from './security-guest-user-fixture.mjs';

env.TZ = HERE;
const REGISTRY = 'https://registry.npmjs.org/';
const TOOLS = 'opt/slicc/tools/node_modules/@ai-ecoverse';
const locked = JSON.parse(
  await readFile(new URL('../../src/packages/package-lock.json', import.meta.url), 'utf8')
).packages;
const latest = async (name) => JSON.parse(await download(`${REGISTRY}${name}/latest`)).dist.tarball;
const SED = '@ai-ecoverse/wasm-sed';

async function put(kernel, tarball, folder) {
  for (const { header, data } of await unpackTar(gunzipSync(tarball)))
    if (header.type === 'file')
      await kernel.writeFile(header.name.replace(/^package/, `/${folder}`), data);
}

async function prepare(kernel) {
  const coreutils = 'node_modules/@ai-ecoverse/wasm-coreutils';
  await put(kernel, await readFile(FILE), `node_modules/${PACKAGE}`);
  await put(kernel, await download(locked[coreutils].resolved), coreutils);
  await put(kernel, await download(await latest(SED)), `node_modules/${SED}`);
  await put(kernel, await download(await latest('@ai-ecoverse/tzdata')), `${TOOLS}/tzdata`);
  const { status, stderr } = await kernel.run(
    [
      'bash',
      '-c',
      `mkdir -p /usr/share /etc; ln -s /${TOOLS}/tzdata/share/zoneinfo /usr/share/zoneinfo; ln -s /usr/share/zoneinfo/${HERE} /etc/localtime`,
    ],
    { cwd: '/' }
  );
  assert.equal(status, 0, stderr);
}

test(`bash ${CANDIDATE} shows the owner’s time zone to a guest’s commands, a cone’s and root’s`, async (t) => {
  const { source, client, rootClient, run, seat } = await guestKernel(t, { prepare });
  await seat();
  const { home } = await source.users.add(SPEC);
  const people = {
    root: [rootClient, '/root'],
    cone: [await client({ user: 'cone', agentId: 'cone:cone' }), '/home/cone'],
    guest: [await client(WORK), home],
  };
  const seen = {};
  for (const [who, [connection, cwd]] of Object.entries(people)) {
    const { stdout, stderr } = await run(connection, ['bash', '-c', SCRIPT], { cwd });
    seen[who] = stdout.trimEnd().split('\n');
    console.log(`candidate: zone, ${who} (Node)\n${said(seen[who])}\n${stderr}`);
  }
  assert.deepEqual(seen, { root: WANTED, cone: WANTED, guest: WANTED });
});
