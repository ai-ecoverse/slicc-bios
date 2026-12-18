import assert from 'node:assert/strict';
import { test } from 'node:test';
import { pressDeep, ready, run, screen, shows } from './bios.mjs';
import { asCone, CLICK, finished, PINNED, seven, started } from './ble-fixture.mjs';
import { shoot } from './shots.mjs';

const HEART_RATE = '0000180d-0000-1000-8000-00805f9b34fb';

test('ble is installed with the base set, a cone in bluetooth lists and requests a device typed in a terminal with the chooser opening at once, and a connected device shows a chip whose Close disconnects it, as the device going away does', async (t) => {
  const page = await seven(t);
  await run(page, 'command -v ble; ble --version; echo "version $?"');
  await shows(page, '/usr/bin/ble');
  await shows(page, 'version 0');
  assert.match(await screen(page), new RegExp(`\\b${PINNED.replaceAll('.', '\\.')}\\s+version 0`));

  await run(
    page,
    'sudo -u cone id -nG; sudo -u cone ble list; sudo -u cone ble request --service heart_rate; echo "typed $?"'
  );
  await shows(page, 'typed 0');
  const typed = await screen(page);
  assert.match(typed, /\bbluetooth\b/);
  assert.match(typed, /no Bluetooth devices/);
  assert.match(typed, /ble1 {2}Polar H10\s+typed 0/);
  assert.deepEqual(await page.evaluate(() => window.bleLog.chooser), [
    {
      active: true,
      options: { filters: [{ services: [HEART_RATE] }], optionalServices: [HEART_RATE] },
    },
  ]);
  assert.deepEqual(await page.evaluate(() => window.clickItems()), []);

  const listed = await asCone(page, 'ble list; echo "listed $?"');
  assert.match(listed.stdout, /^ble1 {2}Polar H10$/m, listed.stderr);
  assert.match(listed.stdout, /listed 0/);

  await run(page, 'ble connect ble1; echo "connected $?"');
  await shows(page, 'connected 0');
  await page.until(() => window.chips().length === 1);
  const [chip] = await page.evaluate(() => window.chips());
  assert.match(chip, /Bluetooth device connected · ble1 \(Polar H10\) · a terminal · \d+:\d\d/);
  await shoot(page, 'ble-live-chip');
  await page.evaluate(() => window.deep('[data-surface="live"] [data-action="live-act"]').click());
  await page.until(() => window.chips().length === 0);
  assert.equal(await page.evaluate(() => window.bleConnected()), false);
  await run(page, 'ble list; echo "after $?"');
  await shows(page, 'after 0');
  assert.match(
    await screen(page),
    /ble list; echo "after \$\?"[\s\S]*ble1 {2}Polar H10(?! \[connected\])[\s\S]*after 0/
  );

  await run(page, 'ble connect ble1; echo "again $?"');
  await shows(page, 'again 0');
  await page.until(() => window.chips().length === 1);
  await page.evaluate(() => window.drop());
  await page.until(() => window.chips().length === 0);
  assert.equal(await page.evaluate(() => window.bleLog.connects), 2);
  assert.equal(await page.evaluate(() => window.bleLog.disconnects), 2);
  assert.equal(await page.evaluate(() => window.prompted), 0);
  assert.deepEqual(page.errors, []);
});

test('an agent’s ble request shows one click item, Choose… opens the chooser inside that click, and Cancel refuses with no Bluetooth device was chosen', async (t) => {
  const page = await seven(t);
  const chosen = await started(page, 'ble request --all; echo "agent $?"');
  await page.until(() => window.clickItems().length === 1);
  const [item] = await page.evaluate(() => window.clickItems());
  assert.equal(item.subject, 'device');
  assert.equal(item.what, 'ble');
  assert.equal(item.here, true);
  assert.equal(item.title, 'Choose a Bluetooth device');
  assert.equal(
    item.body,
    "The agent cone:cone wants to use a Bluetooth device. Click Choose, then pick it in the browser's list."
  );
  assert.equal(item.action, 'Choose…');
  assert.equal(item.requester.kind, 'agent');
  assert.equal(item.expiresAt - item.createdAt, 300000);
  assert.deepEqual(await page.evaluate(() => window.bleLog.chooser), []);
  await shoot(page, 'ble-click-item');
  await pressDeep(page, `${CLICK} [data-action="once"]`);
  const result = await finished(page, chosen);
  assert.match(result.stdout, /ble1 {2}Polar H10/, result.stderr);
  assert.match(result.stdout, /agent 0/);
  assert.match(result.stderr, /ble: waiting for a click in SLICC's tab: choose a Bluetooth device/);
  assert.deepEqual(await page.evaluate(() => window.bleLog.chooser), [
    { active: true, options: { acceptAllDevices: true } },
  ]);
  await page.until(() => window.clickItems().length === 0);

  const cancelled = await started(page, 'ble request --all; echo "cancelled $?"');
  await page.until(() => window.clickItems().length === 1);
  await pressDeep(page, `${CLICK} [data-action="deny"]`);
  const refused = await finished(page, cancelled);
  assert.match(refused.stdout, /cancelled 1/);
  assert.match(refused.stderr, /ble: no Bluetooth device was chosen/);
  assert.equal(await page.evaluate(() => window.bleLog.chooser.length), 1);
  assert.equal(await page.evaluate(() => window.prompted), 0);
  assert.deepEqual(page.errors, []);
});

test('a cone in bluetooth lists, connects, reads services and a characteristic, its ble write is EACCES before the page sees it, and sudo ble write works', async (t) => {
  const page = await seven(t);
  await page.evaluate(() => window.grant());
  const reads = await asCone(
    page,
    'id -nG; ble list; ble connect ble1; ble services ble1; ble read ble1 heart_rate body_sensor_location; echo "reads $?"'
  );
  assert.match(reads.stdout, /\bbluetooth\b/, reads.stderr);
  assert.match(reads.stdout, /^ble1 {2}Polar H10$/m, reads.stderr);
  assert.match(reads.stdout, /"uuid":"0000180d-0000-1000-8000-00805f9b34fb"/, reads.stderr);
  assert.match(reads.stdout, /\n01\nreads 0/, reads.stderr);
  assert.equal(await page.evaluate(() => window.bleLog.connects), 1);
  assert.equal(await page.evaluate(() => window.bleLog.reads), 1);

  const writes = await asCone(
    page,
    'printf \'\\002\' | ble write ble1 heart_rate body_sensor_location; echo "write $?"'
  );
  assert.match(writes.stdout, /write 1/);
  assert.match(writes.stderr, /ble: ble\.write is not allowed for this user/);
  assert.deepEqual(await page.evaluate(() => window.bleLog.writes), []);

  await run(
    page,
    'echo \'NOPASSWD cone Cmnd *\' > /etc/sudoers.d/cone-ble && chmod 0440 /etc/sudoers.d/cone-ble; echo "rule $?"'
  );
  await shows(page, 'rule 0');
  const sudo = await asCone(
    page,
    'printf \'\\002\' | sudo -n ble write ble1 heart_rate body_sensor_location; echo "sudo $?"'
  );
  assert.match(sudo.stdout, /sudo 0/, sudo.stderr);
  assert.deepEqual(await page.evaluate(() => window.bleLog.writes), [
    ['00002a38-0000-1000-8000-00805f9b34fb', [0x02]],
  ]);
  assert.deepEqual(page.errors, []);
});

test('a boot on an /etc/group without bluetooth adds it with gid 110 and puts every cone and scoop in it, and a scoop the agent adds joins it too', async (t) => {
  const page = await seven(t);
  const scoop = await page.evaluate(() =>
    globalThis.sliccAgentSource().users.add({
      name: 'scoop-site',
      groups: ['cone'],
      homeGroup: 'cone',
      homeMode: 0o2750,
      umask: 0o027,
    })
  );
  assert.ok(scoop.groups.includes(110), JSON.stringify(scoop));
  assert.ok(!scoop.groups.includes(27), JSON.stringify(scoop));
  await page.evaluate(() =>
    globalThis.sliccAgentSource().users.add({ name: 'cone-2', groups: [] })
  );
  await run(
    page,
    "grep -v '^bluetooth:' /etc/group > /tmp/group && cat /tmp/group > /etc/group; grep -c '^bluetooth:' /etc/group; echo \"gone $?\""
  );
  await shows(page, 'gone 1');

  await page.reload();
  await ready(page);
  const bluetooth = await page.evaluate(async () =>
    (await globalThis.sliccAgentSource().groups.list()).find((group) => group.name === 'bluetooth')
  );
  assert.equal(bluetooth?.gid, 110, JSON.stringify(bluetooth));
  assert.deepEqual([...bluetooth.members].sort(), ['cone', 'cone-2', 'scoop-site']);
  const ids = await asCone(page, 'id -nG');
  assert.match(ids.stdout, /\bbluetooth\b/);
  const scoopIds = await page.evaluate(async () => {
    const client = await globalThis.sliccRequestsClient();
    try {
      return await client.run(['bash', '-c', 'id -nG'], {
        user: 'scoop-site',
        tag: '{"kind":"agent","agentId":"scoop:site"}',
      });
    } finally {
      await client.close();
    }
  });
  assert.match(scoopIds.stdout, /\bbluetooth\b/, scoopIds.stderr);
  assert.doesNotMatch(scoopIds.stdout, /\bsudo\b/);
  await assert.rejects(
    page.evaluate(() => globalThis.sliccAgentSource().groups.addMember('bluetooth', 'scoop-site')),
    /bios refuses the group bluetooth/
  );
  assert.deepEqual(page.errors, []);
});
