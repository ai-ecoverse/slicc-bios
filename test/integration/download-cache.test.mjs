import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { downloaded } from './download-cache.mjs';

const run = promisify(execFile);
const FILL = fileURLToPath(new URL('download-cache-fixture.mjs', import.meta.url));
const PROGRAMS = ['the whole toold\n', 'the whole tool\n'];
const HOLDING_TAR = `#!/bin/sh
printf half > "$4/toold"
"$NODE" -e "fetch('$ORIGIN/unpacking')"
PATH="$REAL_PATH" exec tar "$@"
`;

async function release(t, gate = async () => {}) {
  const root = await mkdtemp(join(tmpdir(), 'download-cache-'));
  const [dir, bin, tool] = ['cache', 'bin', 'tool-1'].map((name) => join(root, name));
  for (const path of [dir, bin, tool]) await mkdir(path);
  await writeFile(join(bin, 'tar'), HOLDING_TAR, { mode: 0o755 });
  await writeFile(join(tool, 'toold'), PROGRAMS[0]);
  await writeFile(join(tool, 'tool'), PROGRAMS[1]);
  await run('tar', ['-czf', join(root, 'tool.tgz'), '-C', root, 'tool-1']);
  const tgz = await readFile(join(root, 'tool.tgz'));
  const sha256 = createHash('sha256').update(tgz).digest('hex');
  const seen = [];
  const server = createServer(async (request, response) => {
    seen.push(request.url);
    await gate(request.url);
    response.end(request.url === '/tool.tgz' ? tgz : '');
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise((done) => server.close(done));
    await rm(root, { recursive: true, force: true });
  });
  const origin = `http://127.0.0.1:${server.address().port}`;
  const filled = (vars = {}) =>
    run(process.execPath, [FILL, origin, sha256, dir], {
      env: { ...process.env, NODE_OPTIONS: '', ...vars },
      timeout: 60000,
    }).then(
      ({ stdout }) => JSON.parse(stdout),
      ({ killed, stderr }) =>
        `${killed ? 'not done in 60 s' : stderr}; the server saw ${seen.join(' ')}`
    );
  const holding = {
    NODE: process.execPath,
    ORIGIN: origin,
    REAL_PATH: process.env.PATH,
    PATH: `${bin}:${process.env.PATH}`,
  };
  return { dir, tgz, sha256, seen, filled, holding, url: `${origin}/tool.tgz` };
}

test('two processes that fill a cold cache at once both get the whole programs, and leave no partial files', async (t) => {
  const waiting = new Map();
  const { dir, seen, filled } = await release(t, (url) => {
    const both = waiting.get(url) ?? Promise.withResolvers();
    if (waiting.has(url)) both.resolve();
    waiting.set(url, both);
    return both.promise;
  });
  assert.deepEqual(await Promise.all([filled(), filled()]), [PROGRAMS, PROGRAMS]);
  assert.equal(seen.filter((url) => url === '/tool.tgz').length, 2, seen.join(' '));
  assert.deepEqual((await readdir(dir)).sort(), ['tool', 'tool.tgz']);
  assert.deepEqual((await readdir(join(dir, 'tool'))).sort(), ['tool', 'toold']);
});

test('a process never takes a program that another one is still unpacking', async (t) => {
  const unpacking = Promise.withResolvers();
  const finish = Promise.withResolvers();
  const { filled, holding } = await release(t, async (url) => {
    if (url !== '/unpacking') return;
    unpacking.resolve('unpacking');
    await finish.promise;
  });
  const slow = filled(holding);
  assert.equal(await Promise.race([unpacking.promise, slow]), 'unpacking');
  const quick = await filled();
  finish.resolve();
  assert.deepEqual([quick, await slow], [PROGRAMS, PROGRAMS]);
});

test('a cached download is checked before every use, and one with other bytes is refused', async (t) => {
  const { dir, tgz, sha256, seen, url } = await release(t);
  const file = join(dir, 'tool.tgz');
  await writeFile(file, tgz.subarray(0, 10));
  await downloaded(url, sha256, file);
  assert.deepEqual(await readFile(file), tgz);
  await downloaded(url, sha256, file);
  assert.deepEqual(seen, ['/tool.tgz']);
  await assert.rejects(downloaded(url, '0'.repeat(64), join(dir, 'other.tgz')), {
    message: `${url}: sha256 ${sha256}, not the pinned ${'0'.repeat(64)}`,
  });
  assert.deepEqual(await readdir(dir), ['tool.tgz']);
});
