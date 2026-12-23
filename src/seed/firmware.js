export const OS_RELEASE = 'opt/slicc/os-release';
export const ETC_OS_RELEASE = '/etc/os-release';
export const VENDOR = 'ai-ecoverse';
export const PRODUCT = 'SLICC';
const FIELD = /^([A-Z][A-Z0-9_]*)=(.*)$/;
const VERSION = /^(\d+)\.(\d+)\.\d+(?:[-+][0-9A-Za-z.+-]*)?$/;
const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;
export const LINK = [
  'target=$1 link=$2',
  '[ -f "$target" ] || exit 0',
  '[ -e "$link" ] || [ -L "$link" ] && exit 0',
  'mkdir -p -- "${link%/*}" && ln -s -- "$target" "$link"',
].join('\n');

export function osFields(text) {
  const fields = {};
  for (const line of text.split('\n')) {
    const found = FIELD.exec(line.trim());
    if (!found) continue;
    const [, name, raw] = found;
    fields[name] = /^(["']).*\1$/.test(raw) ? raw.slice(1, -1) : raw;
  }
  return fields;
}

export function dmiOf(text) {
  const { VERSION_ID: version = '', SLICC_BIOS_DATE: date = '' } = osFields(text);
  const release = VERSION.exec(version);
  if (!release) return {};
  const day = DAY.exec(date);
  return {
    bios_vendor: VENDOR,
    bios_version: version,
    ...(day ? { bios_date: `${day[2]}/${day[3]}/${day[1]}` } : {}),
    bios_release: `${Number(release[1])}.${Number(release[2])}`,
    sys_vendor: VENDOR,
    product_name: PRODUCT,
  };
}

export async function releaseOf(root, text) {
  const found = await text(root, OS_RELEASE);
  return osFields(found ?? '').VERSION_ID ?? null;
}

export async function firmware(root, text) {
  const found = await text(root, OS_RELEASE);
  if (found === null) return {};
  const dmi = dmiOf(found);
  return Object.keys(dmi).length ? { dmi } : {};
}

export async function linkOsRelease(kernel) {
  const argv = ['bash', '-c', LINK, 'os-release', `/${OS_RELEASE}`, ETC_OS_RELEASE];
  const { status, stderr } = await kernel.run(argv, { cwd: '/' });
  if (status) throw new Error(`${ETC_OS_RELEASE}: ${stderr.trim() || `exited with ${status}`}`);
}
