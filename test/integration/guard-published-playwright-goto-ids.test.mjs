import { test } from 'node:test';
import { candidateGoto } from './published-playwright-goto.mjs';

test(...candidateGoto('ids', '37d0926972dcb0998e2eaa652733d0d783c38571cb3ba40f7923323cbb77a27f'));
