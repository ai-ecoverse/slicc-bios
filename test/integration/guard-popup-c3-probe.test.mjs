import { test } from 'node:test';

process.env.GUARD_IDS =
  'C3.direct-popup-stays-out,C3.popup-on-redirect-302,C3.redirect-popup-stays-out,C3.popup,C3.popup-self-nav';
process.env.GUARD_POPUP_PROBE = '1';
const { shared } = await import('./guard-set.mjs');

shared('devtools', { group: 'vault', except: ['lagging'] }, (...row) => test(...row));
