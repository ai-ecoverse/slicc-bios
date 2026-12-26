globalThis.location = new URL(`https://${process.argv[2]}/os/`);
Object.defineProperty(globalThis, 'localStorage', { value: { getItem: () => null } });

const { guestKernel } = await import('./security-guest-user-fixture.mjs');

const KEY = '0123456789';
const NAME = `dream-${KEY}`;
const NOTE = '/home/cone/note.md';
const after = [];
const { source, client, run } = await guestKernel({ after: (end) => after.push(end) });

const { name } = await source.users.add({ name: NAME, homeMode: 0o700, umask: 0o002 });
const cone = await client({ user: 'cone', agentId: 'cone:cone' });
await cone.fs.writeFile(NOTE, 'the cone’s note');
const dream = await client({ user: NAME, agentId: `dream:${KEY}` });
const { stdout } = await run(dream, ['who']);
const reader = await client({ user: 'cone', agentId: `dream:${KEY}:reads` });
const read = await reader.fs.readText(NOTE);

console.log(JSON.stringify({ name, runs: stdout, read }));
for (const end of after) await end();
process.exit(0);
