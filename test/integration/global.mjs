import { copyFile, mkdir } from 'node:fs/promises';
import { env } from 'node:process';
import {
  globalSetup as harnessSetup,
  hotspots,
  report,
} from '../../node_modules/@ai-ecoverse/slicc-shared-web/harness/global.mjs';

const AT = new URL(
  '../../node_modules/.cache/slicc-harness/cdn/registry.npmjs.org/@ai-ecoverse/slicc-agent/-/',
  import.meta.url
);

export async function globalSetup(...args) {
  await mkdir(AT, { recursive: true });
  await copyFile(
    new URL('fixtures/agent-bundle/slicc-agent-10.1.2-bundle.1.tgz', import.meta.url),
    new URL('slicc-agent-10.1.2-bundle.1.tgz', AT)
  );
  return harnessSetup(...args);
}

export async function globalTeardown() {
  if (env.SLICC_COVERAGE === '1') await report();
  await hotspots();
}
