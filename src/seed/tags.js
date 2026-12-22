export function agentTag(agentId) {
  return JSON.stringify({ kind: 'agent', agentId });
}

export function labelsOf(stamp) {
  const { tag, tags } = stamp ?? {};
  if (tags === undefined) return tag === undefined ? [] : [tag];
  return Array.isArray(tags) && (tag === undefined || tag === tags[0]) ? tags : null;
}

function parsed(tag) {
  try {
    return JSON.parse(tag);
  } catch {
    return null;
  }
}

export function tagsOf(stamp) {
  return labelsOf(stamp)?.map(parsed);
}

export function agentsIn(stamp) {
  return [stamp?.tag, stamp?.tags].flat().flatMap((tag) => {
    const { kind, agentId } = parsed(tag) ?? {};
    return kind === 'agent' && typeof agentId === 'string' ? [agentId] : [];
  });
}

const GUEST = 'slicc-taint:';
const RUN = 'slicc-clean:';

const carries = ({ tag, tags }, prefixes) =>
  [tag, ...(tags ?? [])].some(
    (each) => typeof each === 'string' && prefixes.some((prefix) => each.startsWith(prefix))
  );

export const fromGuest = (stamp) => carries(stamp, [GUEST]);

export const marked = (stamp) => carries(stamp, [GUEST, RUN]);

const SPAWN_TAGS = 8;

export function runTags({ tag, tags }) {
  const given = [tag, ...(tags ?? [])].filter((each) => typeof each === 'string');
  const marks = [GUEST, RUN].flatMap((prefix) => given.filter((each) => each.startsWith(prefix)));
  return [...new Set([...given.slice(0, 1), ...marks])].slice(0, SPAWN_TAGS);
}

export function terminalTag(where) {
  return JSON.stringify({ kind: 'user', where: `terminal:${where}` });
}

export function followerTag(device) {
  return JSON.stringify({ kind: 'user', where: `follower:${device}` });
}

export function followerDevice(tag) {
  try {
    const { kind, where } = typeof tag === 'string' ? JSON.parse(tag) : tag;
    return kind === 'user' && typeof where === 'string' && where.startsWith('follower:')
      ? where.slice('follower:'.length)
      : null;
  } catch {
    return null;
  }
}

export function session(stamp) {
  const { uid = null, tag, tags = [] } = stamp ?? {};
  const kept = [tag, ...(tags ?? [])].filter((each) => !String(each).startsWith(RUN));
  return JSON.stringify([uid, ...new Set(kept)]);
}
