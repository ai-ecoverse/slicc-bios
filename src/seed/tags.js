export function agentTag(agentId) {
  return JSON.stringify({ kind: 'agent', agentId });
}

export function labelsOf(stamp) {
  const { tag, tags } = stamp ?? {};
  if (tags === undefined) return tag === undefined ? [] : [tag];
  return Array.isArray(tags) && (tag === undefined || tag === tags[0]) ? tags : null;
}

export function tagsOf(stamp) {
  return labelsOf(stamp)?.map((tag) => {
    try {
      return JSON.parse(tag);
    } catch {
      return null;
    }
  });
}

const GUEST = 'slicc-taint:';

export const fromGuest = ({ tag, tags }) =>
  [tag, ...(tags ?? [])].some((each) => typeof each === 'string' && each.startsWith(GUEST));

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

export function session(stamp) {
  const { uid = null, tag, tags = [] } = stamp ?? {};
  const kept = [tag, ...(tags ?? [])].filter((each) => !String(each).startsWith('slicc-clean:'));
  return JSON.stringify([uid, ...new Set(kept)]);
}
