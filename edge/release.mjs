import { readFileSync } from 'node:fs';
import { env } from 'node:process';

export const OS_RELEASE = 'seed/os-release';
const SEMVER = /^(\d+)\.(\d+)\.(\d+)(?:[-+][0-9A-Za-z.+-]*)?$/;
const BUILD = /^[0-9A-Za-z._-]{1,64}$/;

export function ownVersion(manifest = new URL('../package.json', import.meta.url)) {
  const { version } = JSON.parse(readFileSync(manifest, 'utf8'));
  if (typeof version !== 'string' || !SEMVER.test(version)) {
    throw new Error(`package.json has no version os-release can name: ${JSON.stringify(version)}`);
  }
  return version;
}

export function osRelease({
  version = ownVersion(),
  date = new Date(),
  build = env.GITHUB_SHA,
} = {}) {
  if (!SEMVER.test(version)) throw new Error(`not a version: ${JSON.stringify(version)}`);
  if (Number.isNaN(date.getTime())) throw new Error('not a date');
  const lines = [
    'NAME=SLICC',
    'ID=slicc',
    `VERSION_ID=${version}`,
    `VERSION="${version}"`,
    `PRETTY_NAME="SLICC ${version}"`,
    ...(build && BUILD.test(build) ? [`BUILD_ID=${build}`] : []),
    'HOME_URL="https://www.sliccy.com/"',
    'BUG_REPORT_URL="https://github.com/ai-ecoverse/slicc-bios/issues"',
    `SLICC_BIOS_DATE=${date.toISOString().slice(0, 10)}`,
  ];
  return `${lines.join('\n')}\n`;
}
