import assert from 'node:assert/strict';
import { test } from 'node:test';
import { eventually } from './bios.mjs';
import {
  ask,
  asks,
  fakeTab,
  filesOf,
  holding,
  kernelTab,
  pack,
  packages,
  profile,
  read,
  seeds,
} from './installer-release-fixture.mjs';

const TIMEOUT = { timeout: 60000 };
const v1 = await pack('held-fixture', '1.0.0', {
  'index.js': 'export default "version one";\n',
  'old.js': 'export default "only in version one";\n',
});
const v2 = await pack('held-fixture', '2.0.0', { 'index.js': 'export default "version two";\n' });
const many = await Promise.all(
  Array.from({ length: 12 }, (_, at) => pack(`many-${at}`, '1.0.0', { 'index.js': `${at}\n` }))
);
const FILE = '/node_modules/held-fixture/index.js';

test(
  'an update replaces a package whose files a program holds open: the program’s next write fails with ESTALE, and the new version’s files hold only its own bytes',
  TIMEOUT,
  async (t) => {
    const { ledger } = await profile();
    assert.equal((await packages(v1)).error, undefined);
    const kernel = await kernelTab(t);
    const finish = await holding(kernel, FILE);
    const dropped = await holding(kernel, '/node_modules/held-fixture/old.js');
    const asked = asks(t);
    assert.equal((await packages(v2)).error, undefined);
    assert.deepEqual(asked(), ['/node_modules/held-fixture'], 'one request for the whole package');
    assert.deepEqual([await finish(), await dropped()], ['ESTALE', 'ESTALE']);
    assert.deepEqual(await filesOf(v2), v2.files);
    assert.equal(await read('node_modules/held-fixture/old.js'), null);
    assert.equal((await ledger.source('node_modules/held-fixture')).integrity, v2.entry.integrity);
    const again = await packages(v2);
    assert.deepEqual([again.error, again.result.downloaded], [undefined, 0]);
    assert.deepEqual(
      asked(),
      ['/node_modules/held-fixture'],
      'a run with nothing to replace asks for nothing'
    );
  }
);

test(
  'an update removes a package whose file a program holds open: the program’s next write fails with ESTALE and brings nothing back',
  TIMEOUT,
  async (t) => {
    await profile();
    assert.equal((await packages(v1, many[0])).error, undefined);
    const finish = await holding(await kernelTab(t), FILE);
    const asked = asks(t);
    const { error, result } = await packages(many[0]);
    assert.deepEqual([error, result.removed], [undefined, 1]);
    assert.deepEqual(asked(), ['/node_modules/held-fixture']);
    assert.equal(await finish(), 'ESTALE');
    assert.equal(await read(FILE), null);
  }
);

test(
  'SLICC puts back a file of its own that a program changed and still holds open: only that file is asked for, the program’s next write fails with ESTALE, and the restored bytes stay',
  TIMEOUT,
  async (t) => {
    const { ledger } = await profile();
    const files = { 'one.js': 'export const one = 1;\n', 'two.js': 'export const two = 2;\n' };
    assert.equal((await seeds(files)).error, undefined);
    const finish = await holding(await kernelTab(t), '/os/one.js');
    assert.match(await read('os/one.js'), /^CHANGED/);
    await ledger.tamper('/os/one.js');
    const asked = asks(t);
    const { error, result } = await seeds(files);
    assert.deepEqual([error, result.repaired], [undefined, ['/os/one.js']]);
    assert.deepEqual(asked(), ['/os/one.js']);
    assert.equal(await finish(), 'ESTALE');
    assert.equal(await read('os/one.js'), files['one.js']);
  }
);

for (const [tab, speaks, said] of [
  ['runs a kernel that is too old to be asked', false, /too old to release files/],
  ['doesn’t answer', true, /no answer in time/],
]) {
  test(
    `while another tab ${tab}, an update writes every package as it did before there were requests, and it stops asking after the first refusal`,
    TIMEOUT,
    async (t) => {
      const warn = t.mock.method(console, 'warn', () => {});
      await profile();
      await fakeTab(t, { speaks });
      const asked = asks(t);
      const { error, result } = await packages(...many);
      assert.deepEqual([error, result.downloaded], [undefined, many.length]);
      for (const one of many) assert.deepEqual(await filesOf(one), one.files);
      assert.ok(
        asked().length >= 1 && asked().length <= 4,
        `the four downloads that ran at once asked at most once each: ${asked().join(', ')}`
      );
      const lines = warn.mock.calls.map(({ arguments: [line] }) => line);
      assert.equal(lines.length, asked().length);
      for (const line of lines) assert.match(line, said);
    }
  );
}

test(
  'a new installer stops a run that is still asking: it writes nothing after that',
  TIMEOUT,
  async (t) => {
    const { closed } = await profile();
    assert.equal((await packages(v1)).error, undefined);
    await fakeTab(t, { speaks: true });
    const asked = asks(t);
    const stopped = packages(v2);
    await eventually(() => assert.deepEqual(asked(), ['/node_modules/held-fixture']));
    const { result } = await ask('reset', { reason: 'the test replaced it' });
    assert.deepEqual(result, { closed: true, unsettled: 0 });
    assert.equal((await stopped).error, 'the installer stopped: the test replaced it');
    await closed;
    assert.deepEqual(await filesOf(v1), v1.files);
  }
);
