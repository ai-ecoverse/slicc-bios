import { after } from 'node:test';
import { launch } from './chrome.mjs';

export const chrome = await launch();

after(() => chrome.close());
