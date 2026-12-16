import { test } from 'node:test';
import { publishedGoto } from './published-playwright-goto.mjs';

test(
  ...publishedGoto('release', {
    version: '7.21.0',
    url: 'https://github.com/ai-ecoverse/slicc-extension/releases/download/v7.21.0/slicc-extension.zip',
    sha256: 'bb873c171a7f50f09e5e0fdedb67d0859dc5bd1cc212b09dfd0f73914b367fbc',
  })
);

const tag = 'candidate-paused-a8bb2e2-7.21.0';
test(
  ...publishedGoto(tag, {
    version: '7.21.0',
    url: `https://github.com/ai-ecoverse/slicc-extension/releases/download/${tag}/slicc-extension-${tag}.zip`,
    sha256: '35d019fc0743bae30f67b6b8d85b26eed93bd56b96475b28a2216a01a044aaac',
  })
);
