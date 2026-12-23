import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const FIXTURE = fileURLToPath(new URL('./security-dreams-live-fixture.mjs', import.meta.url));
const SEVEN = 'seven.sliccy.ai';
const ASKED = ['add', 'work', 'reads'];

async function at(page) {
  const { stdout } = await promisify(execFile)(process.execPath, [FIXTURE, JSON.stringify(page)], {
    timeout: 120_000,
  });
  return JSON.parse(stdout.trim().split('\n').at(-1));
}

for (const [what, page, open] of [
  ['a live address', { host: SEVEN }, false],
  ['the other live address', { host: 'www.sliccy.ai' }, false],
  ['a live address with another value in storage', { host: SEVEN, value: 'on' }, false],
  ['a live address whose storage can’t be read', { host: SEVEN, broken: 'unreadable' }, false],
  ['a live address without storage', { host: SEVEN, broken: 'gone' }, false],
  ['a live address with the value for a check', { host: SEVEN, value: 'check' }, true],
  ['a preview', { host: 'a-branch.sliccy.ai' }, true],
])
  test(`${what} ${open ? 'takes' : 'refuses'} dreams, as it was when the page started, and cleans up their groups`, async () => {
    const { full, lacking, reads } = await at(page);
    for (const call of ASKED)
      if (open) {
        assert.equal(full[call], 'yes', call);
        assert.match(lacking[call], /^ENOSYS: /, call);
      } else
        for (const said of [full, lacking])
          assert.equal(said[call], 'EPERM: bios refuses dreams at this address', call);
    for (const { groups, guest } of [full, lacking])
      assert.deepEqual([groups, guest], [['users'], 'yes']);
    assert.ok(reads <= 1, `storage was read ${reads} times`);
  });
