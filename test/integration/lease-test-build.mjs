import { readFile } from 'node:fs/promises';

export const leaseTestBuild = 'export const LEASE_PRODUCT_VERSION = 1;';

export async function leaseFixturePage(web) {
  const imports = {};
  for (const file of ['catalog.json', 'protected.mjs']) {
    const specifier = `@ai-ecoverse/slicc-browsers/${file}`;
    const path = `/policy/${file}`;
    web.overrides.set(path, await readFile(new URL(import.meta.resolve(specifier))));
    imports[specifier] = path;
  }
  const engine = '@ai-ecoverse/slicc-browsers-engine/protected.mjs';
  imports[engine] = '/policy/browser-engine.mjs';
  web.overrides.set(imports[engine], await readFile(new URL(import.meta.resolve(engine))));
  web.overrides.set(
    '/blank.html',
    `<!doctype html><title>Lease fixture</title><script type="importmap">${JSON.stringify({ imports })}</script>`
  );
  web.overrides.set('/seed/lease-build.js', leaseTestBuild);
}
