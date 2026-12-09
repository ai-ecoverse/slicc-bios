import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

const published = new URL(import.meta.resolve('@ai-ecoverse/slicc-browsers/package.json'));
const revision = '34d16bc8b97d292e4a601d9163d2af3492fb5d6a';
const inputs = {
  'guard-runner.mjs': '51c7f86dad22b33648a3d633b436ae9c9974f321c363171fad7a0c6776e5b022',
  'unparseable-url.mjs': 'edba59b9a85a71f8c47871e6b1b7782315575a17ae02c93d84b2258c194ed30c',
};

export function checkedBytes(label, bytes, expected) {
  const actual = createHash('sha256').update(bytes).digest('hex');
  if (actual !== expected) throw new Error(`${label}: expected SHA-256 ${expected}, got ${actual}`);
  return bytes;
}

export function requireRunnerPin({ name, version }) {
  if (name !== '@ai-ecoverse/slicc-browsers' || version !== '1.46.0') {
    throw new Error(
      `runner fixture requires @ai-ecoverse/slicc-browsers@1.46.0, got ${name}@${version}; retire the 1.46.0 adapter when the producer fix is pinned`
    );
  }
}

export function readRunnerInputs() {
  requireRunnerPin(JSON.parse(readFileSync(published)));
  return Object.fromEntries(
    Object.entries(inputs).map(([file, expected]) => [
      file,
      checkedBytes(`${file} at ${revision}`, readFileSync(new URL(file, published)), expected),
    ])
  );
}
