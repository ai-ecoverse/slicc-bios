import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import set from '@ai-ecoverse/slicc-browsers/guard-vectors.json' with { type: 'json' };
import { DROPPED_HISTORY, groupTargets, partRows, rowKey } from './guard-groups.mjs';

const PATHS = ['devtools', 'extension', 'link'];
const bare = (text) => text.replace(/\s+/g, '').replace(/,([}\])])/g, '$1');

function call(name) {
  const source = readFileSync(new URL(name, import.meta.url), 'utf8');
  const [, path] = source.match(/shared\(\s*'([\w-]+)'/) ?? [];
  const [, group] = source.match(/group: '([\w-]+)'/) ?? [];
  const [, key] = source.match(/\b(variants|except): \['lagging'\]/) ?? [];
  const [, index, count] = source.match(/part: \[(\d+), (\d+)\]/) ?? [];
  const part = index ? [Number(index), Number(count)] : [1, 1];
  const canonical = `import { test } from 'node:test';
import { shared } from './guard-set.mjs';

shared('${path}', { group: '${group}', ${key}: ['lagging']${index ? `, part: [${index}, ${count}]` : ''} }, (...row) => test(...row));`;
  assert.equal(bare(source), bare(canonical), `${name} runs one part of one guard-set group`);
  assert.equal(
    name,
    `guard-set-${path}-${group}${key === 'variants' ? '-lagging' : ''}${index ? `-${index}` : ''}.test.mjs`,
    `${name} is named for its path, group, detach and part`
  );
  const variants = Object.keys(set.variants).filter((variant) =>
    key === 'variants' ? variant === 'lagging' : variant !== 'lagging'
  );
  return { name, path, variants, rows: [...partRows(groupTargets(group), part, group)] };
}

test('every shared guard row except the dropped bfcache restores runs in exactly one guard-set file on each path and detach', () => {
  const files = readdirSync(new URL('./', import.meta.url))
    .filter((name) => /^guard-set-.+\.test\.mjs$/.test(name) && name !== 'guard-set-parts.test.mjs')
    .map(call);
  const every = set.vectors
    .filter((vector) => !DROPPED_HISTORY.includes(vector.id))
    .flatMap((vector) => vector.targets.map((target) => rowKey(vector.id, target)));
  for (const path of PATHS)
    for (const variant of Object.keys(set.variants)) {
      const ran = files
        .filter((file) => file.path === path && file.variants.includes(variant))
        .flatMap((file) => file.rows);
      assert.deepEqual(ran.sort(), [...every].sort(), `${path}, ${variant} detach`);
    }
  assert.deepEqual(
    files.filter((file) => !PATHS.includes(file.path)).map((file) => file.name),
    [],
    'every guard-set file runs one of the three paths'
  );
});
