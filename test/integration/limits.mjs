import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

export async function shorter(chrome, values) {
  let text = await readFile(new URL('../../src/seed/limits.js', import.meta.url), 'utf8');
  for (const [name, value] of Object.entries(values)) {
    const line = new RegExp(`^export const ${name} = \\d+;$`, 'm');
    assert.match(text, line, `src/seed/limits.js exports ${name}`);
    assert.ok(Number.isInteger(value) && value > 0, `${name} is a whole number`);
    text = text.replace(line, `export const ${name} = ${value};`);
  }
  chrome.overrides.set('/seed/limits.js', text);
}
