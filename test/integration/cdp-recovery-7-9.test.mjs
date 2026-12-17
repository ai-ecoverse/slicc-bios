import { test } from 'node:test';
import { recovery } from './cdp-fixture.mjs';

for (const scenario of ['7.9.16', '7.9.13', '7.9.5', '7.9.4']) test(...recovery(scenario));
