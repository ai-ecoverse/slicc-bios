import { test } from 'node:test';
import { stockChain } from './remote-cdp-stock.mjs';

const { title, options, run } = stockChain('extension', { chain: 'stdio' });
test(title, options, (t) => run(t, (name, work) => t.test(name, work)));
