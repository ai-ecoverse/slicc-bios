import assert from 'node:assert/strict';
import { test } from 'node:test';
import { eventually } from './bios.mjs';
import { installed, NO_PROGRESS, shorter, TWO } from './installer-waits-fixture.mjs';

const TIMEOUT = { timeout: 60000 };

shorter({ STUCK_MS: 200, INSTALL_WAIT_MS: 200 });

test(
  'when the browser’s storage never answers, the update and one that waits for it end with an error, and trying again finishes',
  TIMEOUT,
  async () => {
    const { deploy, freeze, tab, v2, whole } = await installed();
    freeze(TWO);
    const both = await Promise.all([1, 2].map(() => tab('packages', deploy(v2))));
    for (const { error } of both) assert.match(error, NO_PROGRESS);
    assert.equal((await tab('packages', deploy(v2))).error, undefined);
    await whole(v2);
  }
);

test(
  'an installer that a newer one replaced in the middle of a file doesn’t put that file in place when it goes on',
  TIMEOUT,
  async () => {
    const { deploy, interrupts, loseInstaller, pack, read, reset, storage, tab, v2, whole } =
      await installed();
    const v3 = await pack('waits', '3.0.0', { 'index.js': 'export default "three";\n' });
    reset('chrome', { missing: true });
    const half = Promise.withResolvers();
    const goOn = Promise.withResolvers();
    interrupts(TWO, () => {
      loseInstaller();
      half.resolve();
      return goOn.promise;
    });
    const first = tab('packages', deploy(v2));
    await half.promise;
    assert.equal((await tab('packages', deploy(v3))).error, undefined);
    assert.equal((await first).error, undefined);
    const file = 'node_modules/waits/index.js';
    goOn.resolve();
    await eventually(() => assert.deepEqual(storage.aborted, [file]));
    assert.equal(await read(file), v3.files['index.js']);
    await whole(v3);
  }
);

test(
  'an install that is asked for while the installer is being replaced changes nothing',
  TIMEOUT,
  async () => {
    const { ask, deploy, v1, v2, whole } = await installed();
    const late = ask('packages', deploy(v2));
    assert.equal((await ask('reset', { reason: 'test' })).result.closed, true);
    assert.equal((await late).error, 'the installer stopped: test');
    await whole(v1);
  }
);

test(
  'an install that waits for one of an older version ends with an error that names it, and the next one takes over from exactly that one',
  TIMEOUT,
  async () => {
    const { ask, deploy, holdAs, v2, whole } = await installed();
    const old = await holdAs('an-older-installer', 'slicc-packages');
    const { error, holder } = await ask('packages', deploy(v2));
    assert.match(error, /^An earlier install hasn't finished in 1 min\./);
    const other = await ask('packages', { ...deploy(v2), past: 'another-one' });
    assert.equal(other.holder, holder);
    assert.equal((await ask('packages', { ...deploy(v2), past: holder })).error, undefined);
    assert.equal(await old.lost, 'taken away');
    await whole(v2);
  }
);

test(
  'an update check that waits for an install of an older version ends with an error, and Retry takes over',
  TIMEOUT,
  async () => {
    const { deploy, holdAs, v1 } = await installed();
    const { update } = await import('../../src/seed/update.js');
    const from = new URL('./', deploy(v1).from).href;
    const old = await holdAs('an-older-installer', 'slicc-packages');
    const plain = "An earlier install hasn't finished in 1 min. Try again to take over from it.";
    await assert.rejects(update(null, { from }), { message: plain, plain });
    assert.equal(await update(null, { from }), null);
    assert.equal(await old.lost, 'taken away');
  }
);
