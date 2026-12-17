import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { init, parse } from 'es-module-lexer';
import { tests } from '../browser-free.mjs';

await init;

const HARNESS = '@ai-ecoverse/slicc-shared-web';
const escape = (text) => text.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
const top = (spec) =>
  spec
    .split('/')
    .slice(0, spec.startsWith('@') ? 2 : 1)
    .join('/');
const file = (path) => existsSync(path) && statSync(path).isFile();

function bins(root, name) {
  try {
    const { bin } = JSON.parse(
      readFileSync(join(root, 'node_modules', name, 'package.json'), 'utf8')
    );
    return typeof bin === 'string' ? [name.split('/').at(-1)] : Object.keys(bin ?? {});
  } catch {
    return [];
  }
}

function harness(root, spec) {
  const exported = JSON.parse(
    readFileSync(join(root, 'node_modules', HARNESS, 'package.json'), 'utf8')
  ).exports?.[`.${spec.slice(HARNESS.length)}`];
  const path = typeof exported === 'string' ? join('node_modules', HARNESS, exported) : '';
  return /\.m?js$/.test(path) && file(join(root, path)) ? path : undefined;
}

export function reach(root, names) {
  const named = names.map((name) => ({
    name,
    text: new RegExp(`['"\`]${escape(name)}['"\`/]`),
    bins: bins(root, name).map((bin) => `node_modules/.bin/${bin}'`),
  }));
  const scanned = new Map();
  const scan = (path) => {
    if (scanned.has(path)) return scanned.get(path);
    const source = readFileSync(join(root, path), 'utf8');
    const local = [];
    const bare = new Set();
    for (const { specifier } of parse(source)[0]) {
      if (!specifier || specifier.startsWith('node:')) continue;
      if (specifier.startsWith('.')) {
        const target = relative(root, resolve(dirname(join(root, path)), specifier));
        if (/\.m?js$/.test(target) && file(join(root, target))) local.push(target);
      } else {
        bare.add(top(specifier));
        const inside = top(specifier) === HARNESS && harness(root, specifier);
        if (inside) local.push(inside);
      }
    }
    for (const { name, text, bins } of named)
      if (text.test(source) || bins.some((bin) => source.includes(bin))) bare.add(name);
    const found = { local, bare };
    scanned.set(path, found);
    return found;
  };
  const used = Object.fromEntries(names.map((name) => [name, []]));
  for (const test of tests(root)) {
    const seen = new Set();
    const reached = new Set();
    const stack = [test];
    while (stack.length) {
      const path = stack.pop();
      if (seen.has(path)) continue;
      seen.add(path);
      const { local, bare } = scan(path);
      stack.push(...local);
      for (const name of bare) reached.add(name);
    }
    for (const name of names) if (reached.has(name)) used[name].push(test);
  }
  return used;
}
