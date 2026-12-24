import { copyFile, mkdir } from 'node:fs/promises';
import { env } from 'node:process';
import {
  globalSetup as harnessSetup,
  hotspots,
  report,
} from '../../node_modules/@ai-ecoverse/slicc-shared-web/harness/global.mjs';
import { CACHED, FILE } from './wasi-pnpm-candidate.mjs';

export async function globalSetup() {
  await mkdir(new URL('./', CACHED), { recursive: true });
  await copyFile(FILE, CACHED);
  if (env.SLICC_TEST_SOLO !== '1') await harnessSetup();
}

export async function globalTeardown() {
  if (env.SLICC_COVERAGE === '1') await report();
  await hotspots();
}
