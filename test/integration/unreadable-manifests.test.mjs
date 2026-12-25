import assert from 'node:assert/strict';
import { test } from 'node:test';
import { installAgent, project, STARTS_FROM } from '../../src/seed/agent.js';
import { edit } from '../../src/seed/layer.js';
import { protectInstalls } from '../../src/seed/update.js';
import { createUserPackages } from '../../src/seed/user.js';
import {
  completed,
  deployment,
  faults,
  kernel,
  manifestAt,
  opfs,
  USER,
} from './scrub-boot-fixture.mjs';

const OWN = 'opt/user/package.json';
const AGENT = 'opt/agent/package.json';
const NEWER = '8.4.8';
const pad = { 'left-pad': { spec: '1.3.0', field: 'dependencies' } };
const added = { add: pad, pin: {} };
const mine = '{"name":"mine","private":true,"dependencies":{"is-odd":"3.0.1"}}\n';
const zeros = `${'\0'.repeat(mine.length - 1)}\n`;
const says = (path) =>
  `SLICC can't read /${path}, so it leaves it as it is and looks again at the next check.`;

const BROKEN = {
  'zeros where its text belongs': (files, path) => {
    files[path] = zeros;
  },
  'damaged JSON': (files, path) => {
    files[path] = files[path].slice(0, -9);
  },
  'JSON that is no object': (files, path) => {
    files[path] = '[]\n';
  },
  'no answer from the browser': (_, path) => faults.set(path, { read: 'NotReadableError' }),
};

async function world(t, files, strict = true) {
  opfs(files, true);
  protectInstalls(strict, strict);
  t.after(() => {
    protectInstalls(false);
    faults.clear();
  });
  const warned = [];
  t.mock.method(console, 'warn', (line) => warned.push(line));
  const ran = kernel();
  const yours = createUserPackages({
    root: await navigator.storage.getDirectory(),
    kernel: () => ({ run: async () => ({ status: 0 }) }),
    projects: { agent: project },
    strict: () => strict,
    notices: { show() {} },
  });
  return {
    warned: () => warned.filter((line) => line.startsWith("SLICC can't read")),
    tidy: yours.tidy,
    check: (version = STARTS_FROM) =>
      installAgent(ran.started, { read: deployment(version), report: () => undefined }),
  };
}

for (const [how, spoil] of Object.entries(BROKEN)) {
  test(`with ${how}, /opt/user/package.json stays as it is while packages wait to move there, the console says so once, and the next check moves them`, async (t) => {
    const files = { ...completed(STARTS_FROM, added), [OWN]: mine };
    const { tidy, warned } = await world(t, files);
    spoil(files, OWN);
    const before = { [OWN]: files[OWN], [USER]: files[USER] };
    await tidy();
    await tidy();
    assert.deepEqual({ [OWN]: files[OWN], [USER]: files[USER] }, before);
    assert.deepEqual(warned(), [says(OWN)]);
    faults.clear();
    files[OWN] = mine;
    await tidy();
    assert.deepEqual(JSON.parse(files[OWN]).dependencies, {
      'is-odd': '3.0.1',
      'left-pad': '1.3.0',
    });
    assert.deepEqual(JSON.parse(files[USER]).add, {});
  });

  test(`with ${how}, the list of packages added to /opt/agent stays as it is while the agent updates, and its packages move to /opt/user once it reads again`, async (t) => {
    const files = { ...completed(STARTS_FROM, added), [OWN]: mine };
    const { check, tidy, warned } = await world(t, files);
    const whole = files[USER];
    spoil(files, USER);
    const before = files[USER];
    await tidy();
    assert.equal(await check(NEWER), true);
    assert.equal(files[AGENT], manifestAt(NEWER));
    assert.equal(await check(NEWER), false);
    assert.equal(files[USER], before);
    assert.equal(files[OWN], mine);
    assert.deepEqual(warned(), [says(USER)]);
    faults.clear();
    files[USER] = whole;
    await tidy();
    assert.equal(JSON.parse(files[OWN]).dependencies['left-pad'], '1.3.0');
  });

  test(`without enforced users and with ${how}, an edited /opt/agent/package.json stays as it is, and the next check takes the edit`, async (t) => {
    const files = completed(STARTS_FROM);
    const { check, warned } = await world(t, files, false);
    const edited = JSON.parse(files[AGENT]);
    edited.dependencies['left-pad'] = '1.3.0';
    const whole = JSON.stringify(edited);
    files[AGENT] = whole;
    spoil(files, AGENT);
    const before = [files[AGENT], files[USER]];
    assert.equal(await check(), false);
    assert.equal(await check(NEWER), false);
    assert.deepEqual([files[AGENT], files[USER]], before);
    assert.deepEqual(warned(), [says(AGENT)]);
    faults.clear();
    files[AGENT] = whole;
    await check();
    assert.deepEqual(JSON.parse(files[USER]).add, pad);
  });

  test(`with ${how}, Remove in /opt/agent changes nothing and says which file it can't read`, async (t) => {
    const files = completed(STARTS_FROM, added);
    await world(t, files, false);
    const root = await navigator.storage.getDirectory();
    for (const path of [USER, 'var/lib/slicc/agent/package.json']) {
      const whole = files[path];
      spoil(files, path);
      const before = { ...files };
      await assert.rejects(edit(root, project, 'left-pad'), {
        plain: `SLICC can't read /${path}, so it changed nothing. Try again, or fix or move that file in the terminal.`,
      });
      assert.deepEqual(files, before);
      faults.clear();
      files[path] = whole;
    }
    await edit(root, project, 'left-pad');
    assert.deepEqual(JSON.parse(files[USER]).add, {});
  });
}

test('a missing /opt/user/package.json counts as empty: SLICC makes one and moves the packages there', async (t) => {
  const files = completed(STARTS_FROM, added);
  const { tidy, warned } = await world(t, files);
  await tidy();
  assert.deepEqual(JSON.parse(files[OWN]).dependencies, { 'left-pad': '1.3.0' });
  assert.deepEqual(warned(), []);
});
