import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { basename, join } from 'node:path';
import { argv } from 'node:process';

const [origin, sha256, dir] = argv.slice(2);
const { readFile, rename } = fs.promises;
fs.promises.rename = async (from, to) => {
  await fetch(`${origin}/rename/${basename(to)}`);
  return rename(from, to);
};
syncBuiltinESMExports();

const { downloaded, unpacked } = await import('./download-cache.mjs');
const tgz = await downloaded(`${origin}/tool.tgz`, sha256, join(dir, 'tool.tgz'));
const files = await unpacked(tgz, join(dir, 'tool'), ['toold', 'tool']);
console.log(JSON.stringify(await Promise.all(files.map((file) => readFile(file, 'utf8')))));
