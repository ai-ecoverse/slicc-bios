import { agentTag } from '../../src/seed/tags.js';
import { agentFor } from '../../src/seed/users.js';

export const runAs = (user, cwd = '/') =>
  user && user !== 'root' ? { cwd: `/home/${user}`, user, tag: agentTag(agentFor(user)) } : { cwd };
