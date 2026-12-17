import { test } from 'node:test';
import { recovery } from './cdp-fixture.mjs';

for (const scenario of ['7.5.1', '7.6.2', '7.6.3', '7.6.4']) test(...recovery(scenario));
