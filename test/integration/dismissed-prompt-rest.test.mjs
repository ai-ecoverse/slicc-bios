import assert from 'node:assert/strict';
import { test } from 'node:test';
import { attachKernel, createNodeKernel } from '@ai-ecoverse/slicc-kernel/node';
import { BUSY, openUrl, pageRequests } from '../../src/seed/requests.js';
import { addCone, deviceGroups, kernelSource } from '../../src/seed/users.js';
import { sealedRelay } from '../../src/seed/vault.js';
import { eventually } from './bios.mjs';
import { seven } from './capture-switch-click-fixture.mjs';
import { bounded } from './full-storage-security-fixture.mjs';

const PROBE = `export default async function (ctx) {
  const file = await ctx.open('/dev/embedder', { read: true, write: true });
  await ctx.write(file.fd, ctx.argv[1] + '\\n');
  await ctx.read(file.fd, 100);
  return 0;
}
`;
const PAGE = ['probe', JSON.stringify({ kind: 'open.url', url: 'https://example.test/' })];
const MICROPHONE = ['probe', JSON.stringify({ kind: 'audio.record', seconds: 1 })];
const SECRET = ['sealed', 'ask', 'TIDE_TOKEN'];

async function desk(t) {
  const prompts = [];
  const state = { answer: async () => false };
  const prompted = (what) => {
    prompts.push(what);
    return state.answer();
  };
  const pages = pageRequests({
    show: ({ title }) => prompted(title),
    handlers: { 'open.url': openUrl({ open: () => {} }) },
  });
  const { clicks, handlers } = seven();
  clicks.on('approvals', (list) => {
    for (const { id, title } of list)
      void prompted(title).then((yes) => clicks.decide(id, yes ? 'once' : 'deny'));
  });
  const kernel = await createNodeKernel({
    users: 'enforce',
    sealed: sealedRelay({
      call: async () => ({
        reply: (await prompted('Enter TIDE_TOKEN'))
          ? { v: 1, state: 'done', placeholder: `fnox_proxy_${'a'.repeat(24)}`, record: 'ready' }
          : { v: 1, state: 'cancelled' },
      }),
    }),
  });
  t.after(() => kernel.terminate());
  await addCone(kernel);
  await deviceGroups(kernel);
  await kernel.writeFile(
    '/node_modules/probe/package.json',
    JSON.stringify({ slicc: { commands: { probe: { abi: 'js', module: 'probe.mjs' } } } })
  );
  await kernel.writeFile('/node_modules/probe/probe.mjs', PROBE);
  const source = kernelSource(kernel, {
    kinds: { 'open.url': {}, 'audio.record': {} },
    handle: async (request) => {
      if (request.kind === 'open.url') return pages.handle(request);
      await handlers[request.kind](request, { gesture: async () => {} });
      return 'recorded';
    },
  });
  const cone = await attachKernel(await source.connect({ user: 'cone', agentId: 'cone:cone' }));
  const run = (argv, tag) => bounded(cone.run(argv, { cwd: '/', tag }), `${argv[0]} as ${tag}`);
  return { prompts, run, state };
}

for (const [what, argv] of [
  ['open a page', PAGE],
  ['use the microphone', MICROPHONE],
  ['enter a secret', SECRET],
])
  test(`after you dismiss a cone’s request to ${what}, its next command is refused without a prompt, and a guest’s run still asks`, async (t) => {
    const { prompts, run, state } = await desk(t);
    const first = await run(argv, 'slicc-clean:7f0c');
    assert.equal(prompts.length, 1, `prompts: ${prompts.join(', ')}`);
    assert.notEqual(first.status, 0);
    state.answer = async () => true;
    const next = await run(argv, 'slicc-clean:b21e');
    assert.equal(prompts.length, 1, `the next command prompted again: ${prompts.join(', ')}`);
    assert.notEqual(next.status, 0);
    assert.match(next.stderr, /dismissed/);
    const guest = await run(argv, 'slicc-taint:guest-1');
    assert.equal(prompts.length, 2, `the guest’s run didn’t prompt: ${prompts.join(', ')}`);
    assert.equal(guest.status, 0, guest.stderr);
  });

test('while a cone’s request waits, its next command is refused instead of opening a second prompt', async (t) => {
  const waiting = Promise.withResolvers();
  t.after(() => waiting.resolve(false));
  const { prompts, run, state } = await desk(t);
  state.answer = () => waiting.promise;
  const first = run(PAGE, 'slicc-clean:7f0c');
  first.catch(() => undefined);
  await eventually(() => assert.equal(prompts.length, 1, 'the first command never prompted'));
  state.answer = async () => false;
  const next = await run(PAGE, 'slicc-clean:b21e');
  assert.equal(prompts.length, 1, `a second prompt opened: ${prompts.join(', ')}`);
  assert.notEqual(next.status, 0);
  assert.ok(next.stderr.includes(BUSY), next.stderr);
  waiting.resolve(true);
  assert.equal((await first).status, 0);
});
