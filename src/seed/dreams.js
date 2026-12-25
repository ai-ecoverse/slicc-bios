import {
  CALLS,
  CONE,
  demote,
  failure,
  filtered,
  given,
  launching,
  OFFLINE,
  READING,
  readable,
  refused,
  rootFiles,
  same,
  WORK,
} from './guests.js';
import { openFolder } from './mount-access.js';
import { production } from './site.js';
import { agentTag } from './tags.js';

const USER = /^dream-[0-9a-f]{10}$/;
const READS = /^dream:[0-9a-f]{10}:reads$/;
const ACCOUNT = { homeMode: 0o700, umask: 0o002 };
const APART = { ...WORK, network: false };

function opened() {
  if (!production(globalThis.location?.hostname)) return true;
  try {
    return globalThis.localStorage.getItem('slicc-os.dreams') === 'check';
  } catch {
    return false;
  }
}

export const dreamsOpen = opened();

export const dreamAgent = (user) => (USER.test(user) ? user.replace('-', ':') : null);

export const isDream = (user) => /^dream-/.test(user);

export const asksForDream = ({ user, agentId }) => isDream(user) || /^dream:/.test(agentId);

const within = (options, wanted) =>
  Object.entries(options).every(
    ([key, value]) => Object.hasOwn(wanted, key) && wanted[key] === value
  );

export function dreamUsers({ kernel, attach, privileged, ready }) {
  const files = rootFiles(kernel, attach);
  const able = (who) => ready(who, [OFFLINE]);

  async function read(user, agentId, options) {
    if (!READS.test(agentId) || !CONE.test(user) || !within(options, READING))
      throw refused(`${agentId} as the kernel user ${user}`);
    able(agentId);
    const port = await kernel.connect({ user, tag: agentTag(agentId), ...READING });
    const check = async (path) => readable(kernel, await files(), path, 'a dream');
    return filtered(port, agentId, CALLS.reads, { check });
  }

  async function work(user, agentId, options) {
    if (!dreamAgent(user) || dreamAgent(user) !== agentId || !within(options, APART))
      throw refused(`${agentId ?? 'an agent'} as the kernel user ${user}`);
    able(agentId);
    await demote(kernel, privileged, [user]);
    const open = await openFolder(kernel, await files(), user);
    if (open) throw failure('ENOTSUP', open);
    const port = await kernel.connect({
      user,
      tag: agentTag(agentId),
      ...APART,
    });
    return filtered(port, agentId, CALLS.work, { launch: launching({ offline: true }) });
  }

  return {
    connect: async ({ user, agentId, ...options }) =>
      (dreamAgent(user) ? work : read)(user, agentId, given(options)),
    async add({ name, ...fields }) {
      if (!dreamAgent(name) || !same(given(fields), ACCOUNT))
        throw refused(`the kernel user ${name}: a dream is dream-<10 hex digits>, home 0700`);
      able(name);
      await kernel.users.add({ name, ...ACCOUNT });
      await demote(kernel, privileged, [name]);
      return (await kernel.users.list()).find((user) => user.name === name);
    },
  };
}
