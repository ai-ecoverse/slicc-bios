import { test } from 'node:test';
import { stockChain } from './remote-cdp-stock.mjs';

const { title, options, run } = stockChain('link');
test(title, options, (t) => run(t, (name, work) => t.test(name, work)));
