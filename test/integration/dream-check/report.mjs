import { appendFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { env } from 'node:process';
import { ANSWER } from './meter.mjs';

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

const answers = (count) => (count === 1 ? '1 answer' : `${count} answers`);

const ends = ({ cut, unread }) => [
  ...(cut
    ? [
        `**${answers(cut)} of the model reached the check's limit of ${ANSWER} tokens and was cut off there.** A dream that failed or stopped half way can come from that.`,
        '',
      ]
    : []),
  ...(unread ? [`Whether the limit cut off ${answers(unread)} is unknown.`, ''] : []),
];

const used = ({ calls, counted, tokens: { input, cacheRead, cacheWrite, output } }) =>
  `Tokens of ${counted} of ${calls} answers: ${input} input, ${cacheRead} read from the cache, ${cacheWrite} written to it, ${output} output.`;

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
  told = [],
  problems,
  keyTrouble,
}) {
  const rows = dreams.map(
    ({ root, state, seconds, excused, changed, added, lost }) =>
      `| ${root} | ${state}${excused ? ', interrupted' : ''} | ${seconds} s | ${changed} | ${added} | ${lost} |`
  );
  const places = told.map(
    ({ root, text, paths }) => `| ${text} | ${root} | ${paths.join(', ') || 'nowhere'} |`
  );
  return [
    alarm(keyTrouble),
    `## Dreams with ${model}: ${problems.length || keyTrouble.length ? 'failed' : 'passed'}`,
    '',
    `${address} at ${commit}, ${kind}: ${seen.calls} of at most ${limits.calls} model calls, ${seen.bytes} of at most ${limits.bytes} bytes of requests.`,
    '',
    used(seen),
    '',
    ...ends(seen),
    ...(rows.length
      ? [
          '| Knowledge base | Dream | Time | Notes changed or removed | Notes added | Lines lost |',
          '| --- | --- | --- | --- | --- | --- |',
          ...rows,
          '',
        ]
      : []),
    ...(places.length
      ? ['| Told | Knowledge base | Where it is |', '| --- | --- | --- |', ...places, '']
      : []),
    ...problems.map((problem) => `- ${problem.split('\n')[0]}`),
  ].join('\n');
}
