import { eventFrame } from './event-frame.mjs';

export const FILED = 'Filed what the cone learned.';

const reply = (blocks, stopReason) =>
  Buffer.concat([
    eventFrame('messageStart', { role: 'assistant' }),
    ...blocks,
    eventFrame('contentBlockStop', { contentBlockIndex: 0 }),
    eventFrame('messageStop', { stopReason }),
    eventFrame('metadata', {
      usage: { inputTokens: 3, outputTokens: 5, totalTokens: 8 },
      metrics: { latencyMs: 1 },
    }),
  ]);

const says = (text) =>
  reply([eventFrame('contentBlockDelta', { contentBlockIndex: 0, delta: { text } })], 'end_turn');

const uses = (toolUseId, { name, input }) =>
  reply(
    [
      eventFrame('contentBlockStart', {
        contentBlockIndex: 0,
        start: { toolUse: { toolUseId, name } },
      }),
      eventFrame('contentBlockDelta', {
        contentBlockIndex: 0,
        delta: { toolUse: { input: JSON.stringify(input) } },
      }),
    ],
    'tool_use'
  );

export const bash = (command) => ({ name: 'bash', input: { command } });

const dreams = new Map();
let made = 0;

export function willDream(root, ...calls) {
  const dream = { id: `dream-${++made}`, calls, results: [] };
  dreams.set(root, dream);
  return dream.results;
}

export async function answer(body) {
  const { messages = [] } = JSON.parse(body.toString());
  const content = messages.at(-1)?.content ?? [];
  const result = content.find((item) => item.toolResult)?.toolResult;
  const said = content.map((item) => item.text ?? '').join(' ');
  for (const [root, { id, calls, results }] of dreams) {
    const asked = result?.toolUseId.startsWith(`${id}-`);
    if (!asked && (result || !said.includes(`is a copy of ${root},`))) continue;
    const at = asked ? Number(result.toolUseId.slice(id.length + 1)) + 1 : 0;
    if (asked) results[at - 1] = result.content.map((item) => item.text ?? '').join('');
    await calls[at]?.first?.();
    return at < calls.length ? uses(`${id}-${at}`, calls[at]) : says(FILED);
  }
  return says('Done.');
}
