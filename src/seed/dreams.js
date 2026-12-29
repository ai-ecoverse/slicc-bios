import { LISTS } from './guest-folders.js';
import { withPrograms } from './guest-list.js';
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
import { openFolder, supportOf } from './mount-access.js';
import { agentTag } from './tags.js';

const USER = /^dream-[0-9a-f]{10}$/;
const READS = /^dream:[0-9a-f]{10}:reads$/;
const ACCOUNT = { homeMode: 0o700, umask: 0o002 };
const APART = { ...WORK, network: false };
const COPIES = '/var/lib/slicc/agent/dreams';
const OWNERS = ['/opt/user/node_modules', '/usr/local'];

export const dreamAgent = (user) => (USER.test(user) ? user.replace('-', ':') : null);

export const isDream = (user) => /^dream-/.test(user);

export const asksForDream = ({ user, agentId }) => isDream(user) || /^dream:/.test(agentId);

const within = (options, wanted) =>
  Object.entries(options).every(
    ([key, value]) => Object.hasOwn(wanted, key) && wanted[key] === value
  );

const homeOf = (user) => `/home/${user}`;
const copyOf = (user) => `${COPIES}/${user.slice('dream-'.length)}`;

export function dreamUsers({ kernel, attach, privileged, ready }) {
  const files = rootFiles(kernel, attach);
  const able = (who) => ready(who, [OFFLINE]);

  async function read(user, agentId, options) {
    if (!READS.test(agentId) || !CONE.test(user) || !within(options, READING))
      throw refused(`${agentId} as the kernel user ${user}`);
    able(agentId);
    const port = await kernel.connect({ user, tag: agentTag(agentId), ...READING });
    const check = async (path, method) =>
      readable(kernel, await files(), path, { who: 'a dream', listing: method === 'readdir' });
    return filtered(port, agentId, CALLS.lists, { check });
  }

  async function makeTmp(own) {
    const tmp = `${homeOf(own.user)}/tmp`;
    const client = await attach(await kernel.connect(own));
    try {
      await client.fs.mkdir(tmp);
    } finally {
      await client.close().catch(() => undefined);
    }
    return tmp;
  }

  async function work(user, agentId, options) {
    if (!dreamAgent(user) || dreamAgent(user) !== agentId || !within(options, APART))
      throw refused(`${agentId ?? 'an agent'} as the kernel user ${user}`);
    able(agentId);
    await demote(kernel, privileged, [user]);
    const open = await openFolder(kernel, await files(), user);
    if (open) throw failure('ENOTSUP', open);
    const own = { user, tag: agentTag(agentId), ...APART };
    const listed = supportOf(kernel)(LISTS);
    if (listed) own.folders = withPrograms(homeOf(user), copyOf(user), ...OWNERS);
    const places = listed ? { home: homeOf(user), tmp: await makeTmp(own) } : {};
    const port = await kernel.connect(own);
    return filtered(port, agentId, CALLS.work, { launch: launching({ offline: true, ...places }) });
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
