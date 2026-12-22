import assert from 'node:assert/strict';
import { test } from 'node:test';
import { attachKernel, createNodeKernel } from '@ai-ecoverse/slicc-kernel/node';
import { UNIDENTIFIED } from '../../src/seed/requests.js';
import { terminalTag } from '../../src/seed/tags.js';
import { addCone, deviceGroups, kernelSource } from '../../src/seed/users.js';
import { eventually } from './bios.mjs';
import { CONE, SCOOP, STILL, seven } from './capture-switch-click-fixture.mjs';

const CAPTURES = [
  ['audio.record', { seconds: 1 }],
  ['capture.camera', STILL],
  ['capture.screen', STILL],
];

const PROGRAM = `export default async function (ctx) {
  const file = await ctx.open('/dev/embedder', { read: true, write: true });
  await ctx.write(file.fd, ctx.argv[1] + '\\n');
  await ctx.read(file.fd, 100);
  return 0;
}
`;

function page() {
  const asked = [];
  const made = seven({
    permission: async () => 'granted',
    agent: async ({ kind }) => {
      asked.push(kind);
      return 'once';
    },
  });
  return { ...made, agentAsked: asked };
}

const agent = (agentId) => JSON.stringify({ kind: 'agent', agentId });

test('a microphone, camera or screen capture from a process SLICC can’t identify is refused before the agent or a person is asked', async () => {
  for (const stamp of [
    { uid: 1000 },
    { uid: 1001 },
    { uid: 4242 },
    {},
    { uid: 1000, tag: 'slicc-cgi:site' },
    { uid: 1000, tag: '{"kind":"agent"}' },
    { uid: 1000, tag: SCOOP.tag },
    { uid: 1001, tag: CONE.tag },
    { uid: 1000, tag: agent('cone:cone-2') },
    { uid: 4242, tag: CONE.tag },
  ])
    for (const [kind, options] of CAPTURES) {
      const { request, agentAsked, seen, ids } = page();
      const { asked } = request(kind, options, stamp);
      await eventually(() =>
        assert.equal(asked.state, 'rejected', `${kind} ${JSON.stringify(stamp)}`)
      );
      assert.deepEqual([asked.name, asked.error], ['NotAllowedError', UNIDENTIFIED]);
      assert.deepEqual([agentAsked, seen.handled, seen.gestures, ids()], [[], [], 0, []]);
    }
});

test('a person’s terminal, a cone, a scoop and a guest still capture from the real kernel', async (t) => {
  const { agentAsked, seen, handlers, clicks } = page();
  const kinds = Object.fromEntries(CAPTURES.map(([kind]) => [kind, {}]));
  const requests = {
    kinds,
    handle: async (request) => {
      await handlers[request.kind](request, { gesture: async () => {} });
      return 'captured';
    },
  };
  clicks.on('approvals', (list) => {
    for (const { id } of list) void clicks.decide(id, 'once');
  });
  const kernel = await createNodeKernel({ users: 'enforce' });
  t.after(() => kernel.terminate());
  await addCone(kernel);
  await deviceGroups(kernel);
  await kernel.writeFile(
    '/node_modules/capture-probe/package.json',
    JSON.stringify({ slicc: { commands: { probe: { abi: 'js', module: 'probe.mjs' } } } })
  );
  await kernel.writeFile('/node_modules/capture-probe/probe.mjs', PROGRAM);
  const source = kernelSource(kernel, requests);
  await source.users.add({ name: 'scoop-late', groups: ['cone'] });
  const terminal = kernel.connect({ tag: terminalTag('1'), requests });
  const cone = () => source.connect({ user: 'cone', agentId: 'cone:cone' });
  const scoop = source.connect({ user: 'scoop-late', agentId: 'scoop:late' });
  for (const [who, port, tag] of [
    ['a terminal', terminal],
    ['a cone', cone()],
    ['a scoop', scoop],
    ['a guest', cone(), 'slicc-taint:guest-seat-1'],
  ]) {
    const client = await attachKernel(await port);
    for (const [kind, options] of CAPTURES) {
      seen.handled.length = 0;
      agentAsked.length = 0;
      const argv = ['probe', JSON.stringify({ kind, ...options })];
      const { status, stderr } = await client.run(argv, { cwd: '/', ...(tag ? { tag } : {}) });
      assert.equal(status, 0, `${who} ${kind}: ${stderr}`);
      assert.deepEqual([agentAsked, seen.handled], [[kind], [kind]], who);
    }
  }
});
