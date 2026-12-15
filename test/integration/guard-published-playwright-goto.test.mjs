import { test } from 'node:test';
import { publishedGoto } from './published-playwright-goto.mjs';

test(
  ...publishedGoto('release', {
    version: '7.21.0',
    url: 'https://github.com/ai-ecoverse/slicc-extension/releases/download/v7.21.0/slicc-extension.zip',
    sha256: 'bb873c171a7f50f09e5e0fdedb67d0859dc5bd1cc212b09dfd0f73914b367fbc',
  })
);
