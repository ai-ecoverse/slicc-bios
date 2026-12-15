import { test } from 'node:test';
import { candidateGoto } from './published-playwright-goto.mjs';

test(...candidateGoto('both', '302b0fbbf8f66997784a76ba5cbde8db0c17f5fea7d37bea07212166b0ed8ad8'));
