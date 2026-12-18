import { env } from 'node:process';
import {
  globalSetup as harnessSetup,
  hotspots,
  report,
} from '../../node_modules/@ai-ecoverse/slicc-shared-web/harness/global.mjs';

export async function globalSetup() {
  if (env.SLICC_TEST_SOLO !== '1') await harnessSetup();
}

export async function globalTeardown() {
  if (env.SLICC_COVERAGE === '1') await report();
  await hotspots();
}
