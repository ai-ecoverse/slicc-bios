import { test } from 'node:test';
import { installedJerk } from './installed-jerk-receipt.mjs';
import { publishedGoto } from './published-playwright-goto.mjs';

const version = '7.21.4';
const sha256 = '89b2ab3f0a53051a87787512b06bcd93d673c45ab8260925d63f62953682eb03';

test(...publishedGoto(version, sha256));
test(...installedJerk(version, sha256));
