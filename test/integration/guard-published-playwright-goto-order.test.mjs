import { test } from 'node:test';
import { candidateGoto } from './published-playwright-goto.mjs';

test(...candidateGoto('order', 'b9ea93d79408f3401574cdf20e73add2439073b64ed46221086695a0cf9a89b4'));
