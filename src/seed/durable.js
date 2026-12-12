export const MARKER = ['.slicc', 'agent-profile.json'];
export const STARTED = 'slicc-os.agent-schema';
export const STARTED_BY = 'slicc-os.agent-schema-by';
export const KNOWN = 3;
const SCHEMAS = new Map([
  [7, 2],
  [8, 2],
  [9, 3],
  [10, 3],
]);
export const PROFILED = 1;
const PROFILES = new Map([[10, 1]]);
export const OLDER =
  'This profile was opened by a newer agent, and its sessions can’t be opened by the agent seven runs now. Seven didn’t start it. Turn on Developer mode and install the newer agent from Install / Update, or wait until seven ships it.';

export const UNRECORDED =
  'Seven couldn’t record this agent’s profile version (storage full?), so it didn’t start it.';

export const UNNUMBERED =
  'Seven doesn’t know which profiles this agent can open: it’s a newer major than any seven knows, and this profile’s marker records a profile number or can’t be read. Seven didn’t start it. Go back to the agent seven ships from Install / Update, or wait until seven ships one that knows this agent.';

const majorOf = (version) => Number(String(version ?? '').split('.')[0]);

export function schemaOf(version) {
  const major = majorOf(version);
  if (!Number.isInteger(major) || major < 7) return 1;
  return SCHEMAS.get(major) ?? Number.POSITIVE_INFINITY;
}

export function profileOf(version) {
  const major = majorOf(version);
  if (!Number.isInteger(major) || major < 10) return 0;
  return PROFILES.get(major) ?? null;
}

export function profileRefusal(version, needed) {
  const own = profileOf(version);
  if (own === null) return needed > 0 ? UNNUMBERED : null;
  return own < needed ? OLDER : null;
}

function profileIn(fields, valid) {
  if (valid && !Object.hasOwn(fields, 'profile')) return 0;
  const profile = fields.profile;
  if (!Number.isInteger(profile) || profile < 0) return PROFILED;
  return valid ? profile : Math.max(profile, PROFILED);
}

const capped = (schema) => Math.min(schema, KNOWN + 1);

async function marker(root) {
  let data;
  try {
    const dir = await root.getDirectoryHandle(MARKER[0]);
    data = await (await (await dir.getFileHandle(MARKER[1])).getFile()).text();
  } catch (error) {
    return error?.name === 'NotFoundError'
      ? { schema: 0, profile: 0 }
      : { schema: KNOWN, profile: PROFILED };
  }
  let parsed = null;
  try {
    parsed = JSON.parse(data);
  } catch {}
  const fields = parsed !== null && typeof parsed === 'object' ? parsed : {};
  const schema = fields.durableSchema;
  const valid = Number.isInteger(schema) && schema >= 1;
  const profile = profileIn(fields, valid);
  return valid ? { schema, read: true, profile } : { schema: KNOWN, profile };
}

function startedBy(storage, raw) {
  try {
    const by = JSON.parse(storage?.getItem(STARTED_BY) ?? 'null');
    return by?.schema === raw && typeof by.agent === 'string' ? by.agent : null;
  } catch {
    return null;
  }
}

function record(storage, found) {
  const raw = Number(storage?.getItem(STARTED) ?? 0) || 0;
  const by = startedBy(storage, raw);
  if (by !== null) return { raw, by, kept: Math.min(raw, capped(schemaOf(by))) };
  if (raw > KNOWN && found.read) return { raw, by, kept: 0 };
  return { raw, by, kept: raw };
}

function write(storage, schema, agent) {
  storage.setItem(STARTED_BY, JSON.stringify({ schema, agent }));
  storage.setItem(STARTED, String(schema));
}

export async function profileSchema(root, storage = globalThis.localStorage) {
  const found = await marker(root);
  return Math.max(record(storage, found).kept, found.schema);
}

export async function profileNumber(root) {
  return (await marker(root)).profile;
}

const refusing = (version, plain) =>
  Object.assign(
    new Error(
      plain === UNNUMBERED
        ? `agent ${version} has no profile number seven knows`
        : `agent ${version} is older than this profile`
    ),
    { plain, older: true }
  );

export async function mayStart(version, { root, storage = globalThis.localStorage } = {}) {
  const wanted = schemaOf(version);
  const found = await marker(root);
  const { raw, by, kept } = record(storage, found);
  if (wanted < Math.max(kept, found.schema)) throw refusing(version, OLDER);
  const unprofiled = profileRefusal(version, found.profile);
  if (unprofiled) throw refusing(version, unprofiled);
  if (wanted <= kept) {
    if (kept !== raw) {
      try {
        write(storage, kept, by);
      } catch {}
    }
    return;
  }
  try {
    write(storage, capped(wanted), version);
  } catch (error) {
    if (wanted > 1 && wanted > found.schema)
      throw Object.assign(new Error(`couldn't record schema ${wanted}: ${error.message}`), {
        plain: UNRECORDED,
        older: true,
      });
  }
}
