import { test } from 'node:test';
import { check } from './guard-redirect-rig.mjs';

test(
  'a redirect to seven or the vault shows the client only its origin, on the extension path, without Fetch and with Fetch pausing requests',
  {
    timeout: 10 * 60 * 1000,
  },
  (t) => check(t, ['none', 'Request'])
);
