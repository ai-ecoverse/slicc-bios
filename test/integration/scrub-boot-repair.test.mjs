import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import {
  installAgent,
  STARTS_FROM,
  startChat,
  UNCHECKED,
  whileStarting,
} from '../../src/seed/agent.js';
import { installTailscale } from '../../src/seed/tailscale.js';
import {
  AGENT,
  agents,
  check,
  checking,
  completed,
  deployedAgent,
  deployment,
  directory,
  faults,
  INSTALLING,
  installed,
  kernel,
  LOCK,
  LOCKS,
  lockAt,
  manifestAt,
  NO_LAYER,
  OFFLINE,
  OTHER_LOCK,
  opfs,
  RECEIPT,
  RESOLVED,
  USER,
} from './scrub-boot-fixture.mjs';

test(`an update check vouches only for the agent version, install receipt and resolved lock it left: another install between that check and the start brings the ${STARTS_FROM} floor back under the start lock, and an identical reinstall doesn't`, async () => {
  const files = checking(installed('8.4.2'));
  opfs(files);
  const { load, starts } = agents();
  const chatWith = () =>
    whileStarting(() => startChat({}, { vault: null, load, fresh: true }), {
      ms: 1000,
      locks: navigator.locks,
    });
  const refused = (version) => (error) => {
    assert.equal(error.plain, UNCHECKED(version));
    assert.equal(error.older, true);
    return true;
  };
  assert.equal(await check(), false);
  await chatWith();
  assert.equal(starts.length, 1, "the rollback this tab's check left didn't start");
  files[RECEIPT] = OTHER_LOCK;
  await assert.rejects(chatWith(), refused('8.4.2'));
  files[RECEIPT] = LOCK;
  files['var/lib/slicc/agent/applied.json'] = '{}';
  await assert.rejects(chatWith(), refused('8.4.2'));
  delete files['var/lib/slicc/agent/applied.json'];
  files[AGENT] = installed('8.4.1')[AGENT];
  await assert.rejects(chatWith(), refused('8.4.1'));
  delete files[RECEIPT];
  files[AGENT] = installed('8.4.2')[AGENT];
  await assert.rejects(chatWith(), refused('8.4.2'));
  files[RECEIPT] = OTHER_LOCK;
  files[AGENT] = installed(STARTS_FROM)[AGENT];
  await chatWith();
  assert.equal(starts.length, 2);
  files[AGENT] = installed('8.4.2')[AGENT];
  files[RECEIPT] = LOCK;
  await chatWith();
  assert.equal(starts.length, 3, "the same rollback after the other install didn't start");
  files[RESOLVED] = `${LOCK}\npackages:\n  other@1.0.0: {}\n`;
  await assert.rejects(chatWith(), refused('8.4.2'));
  delete files[RESOLVED];
  await assert.rejects(chatWith(), refused('8.4.2'));
  files[RESOLVED] = String(LOCK);
  await chatWith();
  assert.equal(starts.length, 4, "the identical reinstall's rollback didn't start");
  assert.equal(await check(), false);
  await chatWith();
  assert.equal(starts.length, 5, "the rollback the next check left didn't start");
});

test('an install whose resolved /opt/agent/pnpm-lock.yaml is gone needs repair: the update check reinstalls it, so the rollback that check leaves starts, and Retry after the lock goes again repairs it once more', async () => {
  const files = checking(installed('8.4.2'));
  delete files[RESOLVED];
  opfs(files, true);
  const { load, starts } = agents();
  const chatWith = () =>
    whileStarting(() => startChat({}, { vault: null, load, fresh: true }), {
      ms: 1000,
      locks: navigator.locks,
    });
  const repaired = kernel();
  const repair = () =>
    installAgent(repaired.started, { read: deployedAgent(LOCK), report: () => undefined });
  assert.equal(await repair(), true);
  assert.equal(files[RESOLVED], LOCK);
  assert.deepEqual(
    repaired.ran.map(({ argv, cwd }) => [argv.split(' ').slice(0, 3).join(' '), cwd]),
    [
      ['pnpm install --frozen-lockfile', '/opt/agent'],
      ['find /opt/agent (', '/'],
    ]
  );
  await chatWith();
  assert.equal(starts.length, 1, "the rollback the repairing check left didn't start");
  delete files[RESOLVED];
  await assert.rejects(chatWith(), (error) => {
    assert.equal(error.plain, UNCHECKED('8.4.2'));
    assert.match(error.plain, /Retry runs the check again\.$/);
    return true;
  });
  assert.equal(await repair(), true);
  assert.equal(files[RESOLVED], LOCK);
  await chatWith();
  assert.equal(starts.length, 2, "Retry's check didn't repair the missing lock");
  assert.equal(await check(), false, 'a check with the lock in place reinstalled the agent');
});

test('a repair that fails offline stays pending until pnpm succeeds: the lock it restored vouches for nothing, not even for the rollback an earlier check left, and Retry runs pnpm again instead of recording the unrepaired tree', async () => {
  const files = checking(installed('8.4.2'));
  opfs(files, true);
  const { load, starts } = agents();
  const chatWith = () =>
    whileStarting(() => startChat({}, { vault: null, load, fresh: true }), {
      ms: 1000,
      locks: navigator.locks,
    });
  const network = { up: false };
  const repaired = kernel(network);
  const repair = () =>
    installAgent(repaired.started, { read: deployedAgent(LOCK), report: () => undefined });
  const installs = () => repaired.ran.filter(({ argv }) => argv.startsWith('pnpm install')).length;
  const refused = (error) => {
    assert.deepEqual([error.plain, error.older], [UNCHECKED('8.4.2'), true]);
    return true;
  };
  assert.equal(await check(), false);
  await chatWith();
  assert.equal(starts.length, 1, "the rollback the check left didn't start");
  delete files[RESOLVED];
  await assert.rejects(repair(), { message: OFFLINE });
  assert.deepEqual(
    [files[RESOLVED], JSON.parse(files[INSTALLING]), installs()],
    [LOCK, NO_LAYER, 1]
  );
  await assert.rejects(chatWith(), refused);
  await assert.rejects(repair(), { message: OFFLINE });
  assert.equal(installs(), 2, "Retry didn't run pnpm again after the failed repair");
  assert.deepEqual(JSON.parse(files[INSTALLING]), NO_LAYER);
  await assert.rejects(chatWith(), refused);
  assert.equal(starts.length, 1, 'the unrepaired tree started');
  network.up = true;
  assert.equal(await repair(), true);
  assert.deepEqual([installs(), files[INSTALLING], files[RESOLVED]], [3, undefined, LOCK]);
  await chatWith();
  assert.equal(starts.length, 2, "the rollback the repair left didn't start");
  assert.equal(await check(), false, 'a check after the repair reinstalled the agent');
});

test("an interrupted deployment doesn't become a user pin: when an 8.4.2 deployment wrote its manifest and pnpm failed, and the deployment is 8.4.3 again, Retry installs 8.4.3 from the layer the marker saved, with no user pin", async () => {
  const files = completed(STARTS_FROM);
  opfs(files, true);
  const network = { up: false };
  const ran = kernel(network);
  const deploy = (version) =>
    installAgent(ran.started, { read: deployment(version), report: () => undefined });
  const installs = () => ran.ran.filter(({ argv }) => argv.startsWith('pnpm install'));
  await assert.rejects(deploy('8.4.2'), { message: OFFLINE });
  assert.deepEqual(
    [files['opt/agent/package.json'], files[RECEIPT], JSON.parse(files[INSTALLING])],
    [manifestAt('8.4.2'), lockAt(STARTS_FROM), NO_LAYER]
  );
  network.up = true;
  assert.equal(await deploy(STARTS_FROM), true);
  assert.deepEqual(
    installs().map(({ argv }) => argv.split(' ').slice(0, 3).join(' ')),
    ['pnpm install --frozen-lockfile', 'pnpm install --frozen-lockfile']
  );
  assert.deepEqual(
    [files['opt/agent/package.json'], files[RESOLVED], files[RECEIPT], files[INSTALLING]],
    [manifestAt(STARTS_FROM), lockAt(STARTS_FROM), lockAt(STARTS_FROM), undefined]
  );
  assert.deepEqual(JSON.parse(files[USER]), { add: {}, pin: {} }, 'Retry recorded a user pin');
});

test("a first install that fails offline leaves the marker with the layer from user.json, and Retry installs it, with an empty layer when there is no user.json yet, even if the marker can't be read", async (t) => {
  t.after(() => faults.clear());
  const files = {};
  opfs(files, true);
  const network = { up: false };
  const ran = kernel(network);
  const first = () =>
    installAgent(ran.started, { read: deployment(STARTS_FROM), report: () => undefined });
  await assert.rejects(first(), { message: OFFLINE });
  assert.deepEqual(
    [files[RECEIPT], JSON.parse(files[INSTALLING]), files['opt/agent/package.json']],
    [undefined, NO_LAYER, manifestAt(STARTS_FROM)]
  );
  network.up = true;
  faults.set(INSTALLING, { read: 'NotReadableError' });
  assert.equal(await first(), true);
  faults.clear();
  assert.deepEqual(
    [files[RECEIPT], files[INSTALLING], JSON.parse(files[USER])],
    [lockAt(STARTS_FROM), undefined, { add: {}, pin: {} }]
  );
});

test("a Tailscale install whose pnpm fails keeps the lock saved before it, and the same install run again runs pnpm in /opt/tailscale once more and saves the deployment's lock only once pnpm succeeds", {
  timeout: 10000,
}, async (t) => {
  const shipped = (name) =>
    readFile(new URL(`../../src/packages/tailscale/${name}`, import.meta.url), 'utf8');
  const manifest = await shipped('package.json');
  const desired = await shipped('pnpm-lock.yaml');
  const pinned = JSON.parse(manifest).dependencies['@ai-ecoverse/wasm-tailscale'];
  const from = 'https://seven.example.test/packages/tailscale/';
  const served = { [`${from}pnpm-lock.yaml`]: desired, [`${from}package.json`]: manifest };
  const fetched = t.mock.method(globalThis, 'fetch', async (url) =>
    Object.hasOwn(served, String(url))
      ? new Response(served[String(url)])
      : new Response(`the fixture serves nothing at ${url}`, { status: 404 })
  );
  const asked = () => fetched.mock.calls.map(({ arguments: [url] }) => String(url));
  const receipt = 'var/lib/slicc/tailscale/pnpm-lock.yaml';
  const notes = 'home/notes.txt';
  const files = { [receipt]: OTHER_LOCK, [notes]: 'the user’s own notes\n' };
  opfs(files, true);
  const network = { up: false };
  const { ran, started } = kernel(network);
  const install = () => installTailscale(started, { root: directory(files), from, locks: LOCKS });
  const argv = 'pnpm install --frozen-lockfile --trust-lockfile --reporter=ndjson';
  const pnpm = { argv, cwd: '/opt/tailscale' };
  const project = () => [
    files['opt/tailscale/package.json'],
    files['opt/tailscale/pnpm-lock.yaml'],
  ];

  await assert.rejects(install(), { message: OFFLINE, to: pinned });
  assert.deepEqual(asked(), [`${from}pnpm-lock.yaml`, `${from}package.json`]);
  assert.deepEqual(ran, [pnpm]);
  assert.equal(files[receipt], OTHER_LOCK, 'the failed install changed the saved lock');
  assert.deepEqual(project(), [manifest, desired], "/opt/tailscale isn't the deployed project");
  assert.equal(files[notes], 'the user’s own notes\n');

  network.up = true;
  assert.equal(await install(), true);
  assert.deepEqual(asked().slice(2), [`${from}pnpm-lock.yaml`, `${from}package.json`]);
  assert.deepEqual(ran, [pnpm, pnpm], "the second install didn't run pnpm in /opt/tailscale");
  assert.equal(files[receipt], desired, "the install pnpm finished didn't save the deployed lock");
  assert.deepEqual(project(), [manifest, desired]);
  assert.equal(files[notes], 'the user’s own notes\n');
});
