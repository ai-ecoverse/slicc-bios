import { test } from 'node:test';
import { installedJerk } from './installed-jerk-receipt.mjs';
import { publishedGoto } from './published-playwright-goto.mjs';
import { sessionInteropArtifacts } from './session-interop-artifacts.mjs';

let chrome;
const sameChrome = (build) => {
  chrome ??= build;
  return build === chrome;
};

for (const [label, { version, sha256 }] of Object.entries(sessionInteropArtifacts)) {
  const comparison = { label, sameChrome };
  test(...publishedGoto(version, sha256, comparison));
  test(...installedJerk(version, sha256, comparison));
}
