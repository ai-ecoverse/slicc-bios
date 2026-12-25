import assert from 'node:assert/strict';
import { attachKernel } from '@ai-ecoverse/slicc-kernel/node';
import { guestsAtStart, READS_HOMES } from '../../src/seed/guest-homes.js';
import { kernelSource } from '../../src/seed/users.js';
import { GUEST, guestKernel, SPEC, WORK } from './security-guest-user-fixture.mjs';

export const BEFORE = `/home/${GUEST}`;
export const NOW = `/var/guests/${GUEST}`;
export const MARK = `/var/lib/slicc/moving-${GUEST}`;
export const OLDER = '10.16.7';

export async function started(t, { without } = {}) {
  const made = await guestKernel(t, {
    without,
    storage: { agent: OLDER, warn: assert.fail },
  });
  const { kernel, requests, rootClient, seat } = made;
  await seat();
  await kernel.users.add(SPEC);
  const account = async (name = GUEST) =>
    (await kernel.users.list()).find((user) => user.name === name);
  const stat = async (path) => {
    const { uid, gid, mode } = await rootClient.fs.lstat(path);
    return [uid, gid, (mode & 0o7777).toString(8)];
  };
  const restart = async (agent = READS_HOMES, { attach = attachKernel, wait, ...changes } = {}) => {
    const warned = [];
    const storage = { agent, warn: (line) => warned.push(line) };
    const next = { ...kernel, ...changes };
    const { moved } = await guestsAtStart(next, attach, storage);
    if (wait !== false) await moved;
    const source = kernelSource(next, requests, attachKernel, storage);
    const client = async (options = WORK) => attachKernel(await source.connect(options));
    return { source, client, warned, moved };
  };
  return { ...made, account, restart, stat };
}

export const exists = (client, path) => client.fs.exists(path);
export const refuses = (call, message) =>
  assert.rejects(call, { code: 'ENOTSUP', ...(message && { message }) });
