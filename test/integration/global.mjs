import { copyFile, mkdir } from 'node:fs/promises';
import { env } from 'node:process';
import {
  globalSetup as harnessSetup,
  hotspots,
  report,
} from '../../node_modules/@ai-ecoverse/slicc-shared-web/harness/global.mjs';

const CANDIDATE = '12.9.1-23';
const CACHED = new URL(
  '../../node_modules/.cache/slicc-harness/cdn/registry.npmjs.org/@ai-ecoverse/wasi-pnpm/-/',
  import.meta.url
);

export async function globalSetup() {
  await mkdir(CACHED, { recursive: true });
  await copyFile(
    new URL(`fixtures/wasi-pnpm/${CANDIDATE}.tgz`, import.meta.url),
    new URL(`wasi-pnpm-${CANDIDATE}.tgz`, CACHED)
  );
  if (env.SLICC_TEST_SOLO !== '1') await harnessSetup();
}

export async function globalTeardown() {
  if (env.SLICC_COVERAGE === '1') await report();
  await hotspots();
}
