import { readFile } from 'node:fs/promises';

export async function seedPlan() {
  const bios = await readFile(new URL('../../src/bios.js', import.meta.url), 'utf8');
  const [, step] = bios.match(/step\('seed'([\s\S]*?)\n\}\);/);
  const [, list] = step.match(/const files = \[([\s\S]*?)\];/);
  const [, aliases] = bios.match(/const SHARED = \{([^}]+)\};/);
  return {
    files: [...list.matchAll(/'([^']+)'/g)].map(([, name]) => name),
    sources: Object.fromEntries(
      [...aliases.matchAll(/'([^']+)': '([^']+)'/g)].map(([, name, source]) => [name, source])
    ),
  };
}

export async function seedFiles() {
  return (await seedPlan()).files;
}
