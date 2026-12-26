const KEY = 'slicc-os.dreams';
const [{ host, value = null, broken }] = process.argv.slice(2).map((each) => JSON.parse(each));

let kept = value;
let reads = 0;
const storage = {
  getItem(key) {
    if (key !== KEY) return null;
    reads += 1;
    if (broken === 'unreadable') throw new DOMException('no storage', 'SecurityError');
    return kept;
  },
};
Object.defineProperty(globalThis, 'localStorage', { value: broken === 'gone' ? null : storage });
globalThis.location = new URL(`https://${host}/os/`);

const { deviceGroups } = await import('../../src/seed/users.js');
const { groupsOf, guestKernel, SPEC } = await import('./security-guest-user-fixture.mjs');
kept = 'check';

const ID = '0123456789';
const NAME = `dream-${ID}`;
const LEFT = 'dream-abcdef0123';
const ACCOUNT = { homeMode: 0o700, umask: 0o002 };
const after = [];
const t = { after: (end) => after.push(end) };
async function said(call) {
  try {
    await call();
    return 'yes';
  } catch ({ code, message }) {
    return `${code}: ${message}`;
  }
}

async function asked(without) {
  const { kernel, source } = await guestKernel(t, { without });
  await kernel.users.add({ name: LEFT, groups: ['sudo'], ...ACCOUNT });
  await kernel.groups.addMember('cone', LEFT);
  await deviceGroups(kernel);
  return {
    groups: await groupsOf(kernel, LEFT),
    add: await said(() => source.users.add({ name: NAME, ...ACCOUNT })),
    work: await said(() => source.connect({ user: LEFT, agentId: LEFT.replace('-', ':') })),
    reads: await said(() => source.connect({ user: 'cone', agentId: `dream:${ID}:reads` })),
    guest: await said(() => source.users.add(SPEC)),
    noAgent: await said(() => source.connect({ user: LEFT, agentId: null })),
    noAgentId: await said(() => source.connect({ user: LEFT })),
    noAgentAsRoot: await said(() => source.connect({ user: 'root', agentId: null })),
  };
}

const full = await asked([]);
const lacking = await asked(['connect-network-false']);
console.log(JSON.stringify({ full, lacking, reads }));
for (const end of after) await end();
process.exit(0);
