import assert from 'node:assert/strict';
import { test } from 'node:test';
import { attachKernel, createNodeKernel } from '@ai-ecoverse/slicc-kernel/node';
import { createFolders } from '../../src/seed/mounts.js';
import { memoryStorage } from './crest-folders-fixture.mjs';
import { AGENT, DREAM, kernelOf, linkedExit, READS, SPEC } from './security-dreams-fixture.mjs';

test('a program of a dream, known by its user or by any dream tag, gets no HTTP, neither directly nor through the kernel’s proxy, and no installed runtime, while the cone gets all of them and nobody is asked', async (t) => {
  const { source, client, tagged, plain, run, sent, asked, runtimes } = await kernelOf(t);
  await source.users.add(SPEC);
  assert.deepEqual(runtimes.status().active, { '@test/fake-linux': '1.0.0' });
  const reach = async (on) => JSON.parse((await run(on, ['reach'])).stdout);

  const own = await reach(await client('cone', 'cone:cone'));
  assert.equal(own.http, 'from the web');
  assert.match(own.proxy, /^HTTP\/1\.1 200 OK\r\n[ -~\r\n]*from the web$/);
  assert.equal(own.runtime, 'a linux runtime');
  const urls = ['https://example.test/fetched', 'http://example.test/proxied'];
  assert.deepEqual(sent, urls);

  for (const [connect, user, agentId] of [
    [client, DREAM, AGENT],
    [plain, DREAM, 'by user'],
    [tagged, 'cone', READS],
  ]) {
    const got = await reach(await connect(user, agentId));
    assert.match(got.http, /ENETUNREACH/, agentId);
    assert.match(
      got.proxy,
      /^HTTP\/1\.1 502 Bad Gateway\r\n[ -~\r\n]*: SLICC refuses HTTP requests from a knowledge-base dream\n$/,
      agentId
    );
    assert.doesNotMatch(got.runtime, /a linux runtime/, agentId);
    assert.match(got.runtime, /^closed$|ECONN/, agentId);
  }
  assert.deepEqual(sent, urls);
  assert.deepEqual(asked, []);
});

test('with a linked computer as the exit, SLICC refuses a dream’s HTTP request and sends the cone’s through that exit', async (t) => {
  const { source, client, run, sent, exits } = await kernelOf(t);
  await source.users.add(SPEC);
  const exit = exits.add(linkedExit());
  const http = async (user, agentId) =>
    JSON.parse((await run(await client(user, agentId), ['reach'])).stdout).http;
  assert.equal(await http('cone', 'cone:cone'), 'through the exit');
  const used = [...exit.used];
  assert.ok(used.includes('https://example.test/fetched'), used.join());
  assert.match(await http(DREAM, AGENT), /ENETUNREACH/);
  assert.deepEqual(exit.used, used);
  assert.deepEqual(sent, []);
});

test('a dream mounts no folder of a linked computer and no drive, wherever it owns part of the path, while a cone mounts both', async (t) => {
  const folders = createFolders({
    storage: memoryStorage(),
    scope: new EventTarget(),
    linked: { claims: (source) => source === 'laptop/proj' },
    mark() {},
    attach: attachKernel,
    timers: { setTimeout: () => 0, clearTimeout() {} },
    document: null,
    protects: () => false,
  });
  const kernel = await createNodeKernel({ users: 'enforce', ...folders.options });
  t.after(() => kernel.terminate());
  for (const name of ['cone', DREAM]) await kernel.users.add({ name });
  const root = await attachKernel(await kernel.connect());
  const model = { files: { on() {}, list: async () => [], changes: () => [] } };
  await folders.attach(kernel, model);
  const as = async (user) => attachKernel(await kernel.connect({ user }));
  const cone = await as('cone');
  const dream = await as(DREAM);
  await root.fs.mkdir('/tmp');
  await kernel.chmod('/tmp', 0o1777);
  for (const path of [`/home/${DREAM}/drive`, '/tmp/dreamt/deep']) await dream.fs.mkdir(path);
  await dream.fs.symlink('/home/cone', '/tmp/link');
  for (const path of ['/home/cone/drive', '/tmp/coned']) await cone.fs.mkdir(path);

  const allowed = (target, type, source) =>
    Promise.resolve(folders.options.processMounts({ op: 'mount', pid: 1, target, type, source }));
  for (const [type, source] of [
    ['hostfs', 'laptop/proj'],
    ['fsa', 'none'],
  ]) {
    for (const path of [`/home/${DREAM}/drive`, '/tmp/dreamt', '/tmp/dreamt/deep', '/tmp/link'])
      assert.equal(await allowed(path, type, source), false, `${type} on ${path}`);
    for (const path of ['/home/cone/drive', '/tmp/coned'])
      assert.equal(await allowed(path, type, source), true, `${type} on ${path}`);
  }
  await assert.rejects(allowed(`/home/${DREAM}/gone`, 'fsa', 'none'), { code: 'ENOENT' });
});
