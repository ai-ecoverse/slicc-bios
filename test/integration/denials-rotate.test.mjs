import assert from 'node:assert/strict';
import { test } from 'node:test';
import { denialLog, LOG } from '../../src/seed/denials.js';
import {
  asks,
  fakeTab,
  holding,
  kernelTab,
  profile,
  put,
  read,
  root,
} from './installer-release-fixture.mjs';

const TIMEOUT = { timeout: 60000 };
const OLD = `${JSON.stringify({ path: '/old' })}\n`;

const denials = () =>
  denialLog({
    root,
    users: () => null,
    mode: 'enforce',
    cap: OLD.length + 10,
    events: {},
    spool: null,
  });

async function denied(log) {
  void log({ uid: null, op: 'open', path: '/etc/shadow', errno: 'EACCES' });
  await log.flush();
  return JSON.parse(await read(LOG)).path;
}

test(
  'a denials log that is full is rotated while a program has it open: the program’s next append fails with ESTALE, and neither log gets it',
  TIMEOUT,
  async (t) => {
    await profile();
    await put(LOG, OLD);
    const finish = await holding(await kernelTab(t), `/${LOG}`, 'append');
    const asked = asks(t);
    assert.equal(await denied(denials()), '/etc/shadow');
    assert.deepEqual(asked(), [`/${LOG}`]);
    assert.equal(await finish(), 'ESTALE');
    assert.equal(JSON.parse(await read(LOG)).path, '/etc/shadow');
    assert.equal(await read(`${LOG}.1`), `${OLD}CHANGED`);
  }
);

test(
  'a denials log that is full is rotated while another tab runs a kernel too old to be asked',
  TIMEOUT,
  async (t) => {
    const warn = t.mock.method(console, 'warn', () => {});
    await profile();
    await put(LOG, OLD);
    await fakeTab(t, { speaks: false });
    assert.equal(await denied(denials()), '/etc/shadow');
    assert.equal(await read(`${LOG}.1`), OLD);
    assert.match(warn.mock.calls[0].arguments[0], /too old to release files/);
  }
);
