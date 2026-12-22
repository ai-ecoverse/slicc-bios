import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';

export const INSTALLER = new URL('../../src/installer.js', import.meta.url);

const source = readFileSync(INSTALLER, 'utf8');
const urlOf = (name) => new RegExp(`const ${name} =\\s*'([^']+)'`).exec(source)[1];

export const RELEASE = urlOf('RELEASE');

const local = new Map([
  [urlOf('TAR'), import.meta.resolve('modern-tar')],
  [RELEASE, import.meta.resolve('@ai-ecoverse/slicc-kernel')],
]);

registerHooks({
  resolve: (specifier, context, next) =>
    local.has(specifier)
      ? { url: local.get(specifier), shortCircuit: true }
      : next(specifier, context),
});
