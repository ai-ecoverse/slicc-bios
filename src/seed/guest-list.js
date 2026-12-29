import { closeFolders, inHome, MTAB, refusal, shown } from './guest-folders.js';
import { checkMoved, checkRecord, oddHome } from './guest-homes.js';
import { openFolder } from './mount-access.js';

const AGENT = '/var/lib/slicc/agent';
const PROGRAMS = [
  '/bin',
  '/usr/bin',
  '/node_modules',
  '/opt/slicc',
  '/os/runtimes',
  '/usr/local/share/pnpm/global',
  '/usr/share/agent-plugins',
  '/usr/share/skills',
  '/usr/share/zoneinfo',
  `${AGENT}/prompts`,
  `${AGENT}/skills`,
  '/etc/group',
  '/etc/hostname',
  '/etc/localtime',
  MTAB,
  '/etc/os-release',
  '/etc/passwd',
  '/etc/profile',
  '/etc/profile.d/slicc-kernel.sh',
  '/etc/profile.d/slicc.sh',
  '/etc/resolv.conf',
  '/etc/ssl/certs',
];

export const withPrograms = (...own) => [...own, ...PROGRAMS];

const inside = (path, folder) => path === folder || path.startsWith(`${folder}/`);

function foldersFor(guest) {
  const why = oddHome(guest);
  if (why) throw refusal(why);
  return withPrograms(guest.home);
}

const linksLine = (target) =>
  `The computer or program behind the folder at ${shown(target)} may follow links, so each step needs approval. Unmount it, or mount it under /mnt instead.`;

const namesLine = (target) =>
  `SLICC's kernel checks owner and mode by name in the folder at ${shown(target)}, so each step needs approval. Unmount it, or mount it under /mnt instead.`;

const lineFor = ({ followsLinks, checksByName, target }) => {
  if (followsLinks === true) return linksLine(target);
  return checksByName === true ? namesLine(target) : null;
};

export function guestList({ kernel, files, elsewhere, warn }) {
  let told;

  async function recordOf(user) {
    const guest = (await kernel.users.list()).find(({ name }) => name === user);
    if (!guest) throw Object.assign(new Error(`no user ${user}`), { code: 'ENOENT' });
    checkRecord(kernel, guest, elsewhere);
    return guest;
  }

  function near(guest) {
    const folders = foldersFor(guest);
    return ({ target }) =>
      folders.some((folder) => inside(target, folder) || inside(folder, target));
  }

  return {
    options: (guest) => ({ folders: foldersFor(guest) }),
    near,
    follow: (client) => client,
    guard: (_user, connect) => connect(),
    async close(fs, user) {
      await closeFolders(kernel, fs, { user, elsewhere }).catch(({ message }) => {
        if (message !== told) warn(`guests: ${message}`);
        told = message;
      });
      return recordOf(user);
    },
    async look(user) {
      checkMoved(kernel);
      const guest = await recordOf(user);
      const listed = near(guest);
      const open = await openFolder(kernel, await files(), user, listed);
      if (open) throw refusal(open);
      const line = (await kernel.mounts()).filter(listed).map(lineFor).find(Boolean);
      if (line) throw refusal(line);
      return { homePassed: inHome(guest.home) };
    },
  };
}
