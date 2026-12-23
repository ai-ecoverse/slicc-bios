import { appendFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { env } from 'node:process';

export const FOLDER = 'dream-check-report';
export const REPLACE = 'The Bedrock key has to be replaced';

export const workDir = () => join(env.RUNNER_TEMP ?? tmpdir(), 'dream-check');

export async function removed(dir, remove = rm) {
  const options = { recursive: true, force: true, maxRetries: 10, retryDelay: 500 };
  await remove(dir, options).catch(() => {});
  return !existsSync(dir);
}

export function publish(files, { holds }, dir) {
  const leaking = Object.keys(files).filter((name) => holds(files[name]));
  if (leaking.length) return leaking;
  mkdirSync(dir, { recursive: true });
  for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
  return [];
}

export function tell(text, { file = env.GITHUB_STEP_SUMMARY, log = console.log } = {}) {
  log(text);
  if (file) appendFileSync(file, `${text}\n`);
}

export const alarm = (reasons) =>
  reasons.length ? `## ${REPLACE}\n\n${reasons.map((reason) => `- ${reason}\n`).join('')}` : '';

export function summary({
  address,
  commit,
  kind,
  model,
  seen,
  limits,
  dreams,
  problems,
  keyTrouble,
}) {
  const rows = dreams.map(
    ({ root, state, seconds, excused, changed, added, lost }) =>
      `| ${root} | ${state}${excused ? ', the folder was away' : ''} | ${seconds} s | ${changed} | ${added} | ${lost} |`
  );
  return [
    alarm(keyTrouble),
    `## Dreams with ${model}: ${problems.length || keyTrouble.length ? 'failed' : 'passed'}`,
    '',
    `${address} at ${commit}, ${kind}: ${seen.calls} of at most ${limits.calls} model calls, ${seen.bytes} of at most ${limits.bytes} bytes of requests.`,
    '',
    ...(rows.length
      ? [
          '| Knowledge base | Dream | Time | Notes changed or removed | Notes added | Lines lost |',
          '| --- | --- | --- | --- | --- | --- |',
          ...rows,
          '',
        ]
      : []),
    ...problems.map((problem) => `- ${problem.split('\n')[0]}`),
  ].join('\n');
}
