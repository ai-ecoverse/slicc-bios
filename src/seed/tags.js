export function agentTag(agentId) {
  return JSON.stringify({ kind: 'agent', agentId });
}

function agentIn(tag) {
  try {
    const { kind, agentId } = JSON.parse(tag);
    return kind === 'agent' && typeof agentId === 'string' ? agentId : '';
  } catch {
    return '';
  }
}

const isDream = (user) => /^dream-/.test(user ?? '');
const dreamUids = new Set();

export function knowUser({ name, uid }) {
  if (isDream(name)) dreamUids.add(uid);
  else dreamUids.delete(uid);
}

export function dreaming(stamp) {
  if (isDream(stamp?.user) || dreamUids.has(stamp?.uid)) return true;
  const tags = [stamp?.tag, ...(stamp?.tags ?? [])];
  return tags.some((tag) => agentIn(tag).startsWith('dream:'));
}

export function noDream(stamp, what) {
  if (dreaming(stamp))
    throw new DOMException(`a knowledge-base dream can't ${what}`, 'NotAllowedError');
}

export const NO_HTTP = 'SLICC refuses HTTP requests from a knowledge-base dream';

export function noDreamHttp(stamp) {
  if (dreaming(stamp)) throw Object.assign(new Error(NO_HTTP), { code: 'ENETUNREACH' });
}

export function terminalTag(where) {
  return JSON.stringify({ kind: 'user', where: `terminal:${where}` });
}

export function followerTag(device) {
  return JSON.stringify({ kind: 'user', where: `follower:${device}` });
}

export function followerDevice(tag) {
  try {
    const { kind, where } = JSON.parse(tag);
    return kind === 'user' && typeof where === 'string' && where.startsWith('follower:')
      ? where.slice('follower:'.length)
      : null;
  } catch {
    return null;
  }
}
