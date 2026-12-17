import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';

export const LEAD_DAYS = 7;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

const daysAfter = (date, days) =>
  new Date(Date.parse(`${date}T00:00:00Z`) + days * 86400000).toISOString().slice(0, 10);

export function due(manifest, date) {
  if (!DATE.test(date) || Number.isNaN(Date.parse(date)))
    throw new Error(`--date must be YYYY-MM-DD, got ${JSON.stringify(date)}`);
  const repin = daysAfter(date, LEAD_DAYS);
  return {
    date,
    expired: (manifest.compat ?? [])
      .filter((entry) => entry.expires <= date)
      .map(({ file, pinned, introduced, expires, guards }) => ({
        file,
        pinned,
        introduced,
        expires,
        guards,
      })),
    baselines: (manifest.baselines ?? []).filter((entry) => entry.expires <= repin),
  };
}

if (import.meta.main) {
  const { values } = parseArgs({ options: { date: { type: 'string' } } });
  const manifest = JSON.parse(readFileSync(new URL('compat.json', import.meta.url), 'utf8'));
  console.log(JSON.stringify(due(manifest, values.date ?? ''), null, 2));
}
