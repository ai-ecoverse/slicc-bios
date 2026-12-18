import assert from 'node:assert/strict';
import { test } from 'node:test';
import { pressDeep, ready, run, screen, shows } from './bios.mjs';
import { asCone, CLICK, finished, seven, started } from './ble-fixture.mjs';
import { shoot } from './shots.mjs';

const bleSwitch = (page, on) =>
  page.evaluate((on) => document.querySelector('slicc-app').model.switches.set('ble', on), on);

test('the Bluetooth devices switch sits after HID devices and before MIDI devices, ends a ble notify and disconnects every device when turned off, refuses every ble kind before the chooser, survives a reload, and is in no kernel file', async (t) => {
  const page = await seven(t);
  assert.deepEqual(
    (await page.evaluate(() => document.querySelector('slicc-app').model.switches.list())).slice(
      -6
    ),
    [
      { key: 'serial', label: 'Serial ports', on: true },
      { key: 'usb', label: 'USB devices', on: true },
      { key: 'hid', label: 'HID devices', on: true },
      { key: 'ble', label: 'Bluetooth devices', on: true },
      { key: 'midi', label: 'MIDI devices', on: true },
      { key: 'previews', label: 'Public previews', on: true },
    ]
  );
  await page.evaluate(() => window.grant());
  const connected = await asCone(page, 'ble connect ble1; echo "cone $?"');
  assert.match(connected.stdout, /cone 0/, connected.stderr);
  await page.until(() => window.chips().length === 1);
  const [chip] = await page.evaluate(() => window.chips());
  assert.match(chip, /Bluetooth device connected · ble1 \(Polar H10\) · cone · \d+:\d\d/);
  await run(page, 'ble notify ble1 heart_rate heart_rate_measurement; echo "notify $?"');
  await page.until(() => window.bleNotifying());
  await page.evaluate(() => window.beat([0x06, 0x48]));
  await shows(page, '06 48');
  await bleSwitch(page, false);
  await shows(page, "ble: Bluetooth devices are off in SLICC's settings");
  await shows(page, 'notify 1');
  assert.match(
    await screen(page),
    /06 48[\s\S]*ble: Bluetooth devices are off in SLICC's settings[\s\S]*notify 1/
  );
  await page.until(() => window.chips().length === 0);
  assert.equal(await page.evaluate(() => window.bleConnected()), false);
  assert.equal(await page.evaluate(() => window.bleNotifying()), false);
  assert.equal(await page.evaluate(() => window.bleLog.disconnects), 1);

  await run(
    page,
    'ble list; echo "list off $?"; ble request --all; echo "request off $?"; ble connect ble1; echo "connect off $?"; ble services ble1; echo "services off $?"; ble read ble1 heart_rate body_sensor_location; echo "read off $?"; ble notify ble1 heart_rate heart_rate_measurement; echo "notify off $?"; printf x | ble write ble1 heart_rate body_sensor_location; echo "write off $?"; ble disconnect ble1; echo "disconnect off $?"'
  );
  await shows(page, 'disconnect off 1');
  const off = await screen(page);
  for (const name of [
    'list',
    'request',
    'connect',
    'services',
    'read',
    'notify',
    'write',
    'disconnect',
  ])
    assert.match(
      off,
      new RegExp(`ble: Bluetooth devices are off in SLICC's settings\\s+${name} off 1`)
    );
  const agent = await asCone(page, 'ble request --all; echo "agent off $?"');
  assert.match(agent.stdout, /agent off 1/);
  assert.match(agent.stderr, /Bluetooth devices are off in SLICC's settings/);
  assert.deepEqual(await page.evaluate(() => window.bleLog.chooser), []);
  assert.deepEqual(await page.evaluate(() => window.clickItems()), []);
  assert.equal(await page.evaluate(() => window.bleLog.connects), 1);
  assert.equal(await page.evaluate(() => window.bleLog.reads), 0);
  assert.deepEqual(await page.evaluate(() => window.bleLog.writes), []);

  await run(
    page,
    'grep -rlsF slicc-os.switches /etc /home /root /tmp /var 2>/dev/null; echo "kernel files checked"'
  );
  await shows(page, 'kernel files checked');
  assert.doesNotMatch(
    (await screen(page)).replace(/grep -rlsF slicc-os\.switches/, ''),
    /slicc-os\.switches/
  );

  await page.reload();
  await ready(page);
  assert.deepEqual(
    await page.evaluate(() =>
      document
        .querySelector('slicc-app')
        .model.switches.list()
        .filter(({ key }) => ['serial', 'usb', 'hid', 'ble'].includes(key))
    ),
    [
      { key: 'serial', label: 'Serial ports', on: true },
      { key: 'usb', label: 'USB devices', on: true },
      { key: 'hid', label: 'HID devices', on: true },
      { key: 'ble', label: 'Bluetooth devices', on: false },
    ]
  );
  await page.evaluate(() => document.querySelector('slicc-app').show('settings'));
  await page.until(() => !!window.deep('[data-surface="switches"] [data-id="ble"]'));
  await shoot(page, 'ble-switch');
  await run(page, 'ble list; echo "still off $?"');
  await shows(page, 'still off 1');
  await bleSwitch(page, true);
  await run(page, 'ble list; echo "back on $?"');
  await shows(page, 'back on 0');
  assert.deepEqual(page.errors, []);
});

test('turning Bluetooth devices off while a ble connect is still in flight disconnects the device again and refuses the connect with no chip, and after turning it back on the device connects afresh', async (t) => {
  const page = await seven(t);
  await page.evaluate(() => window.grant());
  await page.evaluate(() => window.hold('connect'));
  await run(page, 'ble connect ble1; echo "pending $?"');
  await page.until(() => window.bleLog.held.includes('connect'));
  await bleSwitch(page, false);
  await page.evaluate(() => window.release('connect'));
  await shows(page, 'pending 1');
  const refusedScreen = await screen(page);
  const refusal = refusedScreen.indexOf("ble: Bluetooth devices are off in SLICC's settings");
  assert.ok(refusal >= 0, refusedScreen);
  assert.ok(refusedScreen.indexOf('pending 1', refusal) > refusal, refusedScreen);
  await page.until(() => window.bleLog.disconnects === 1);
  assert.equal(await page.evaluate(() => window.bleLog.connects), 1);
  assert.equal(await page.evaluate(() => window.bleConnected()), false);
  assert.deepEqual(await page.evaluate(() => window.chips()), []);

  await bleSwitch(page, true);
  await run(page, 'ble list; echo "listed $?"; ble connect ble1; echo "fresh $?"');
  await shows(page, 'fresh 0');
  const shown = await screen(page);
  assert.match(shown, /ble1 {2}Polar H10\s+listed 0/);
  await page.until(() => window.chips().length === 1);
  assert.equal(await page.evaluate(() => window.bleLog.connects), 2);
  assert.equal(await page.evaluate(() => window.bleConnected()), true);
  assert.deepEqual(page.errors, []);
});

test('turning Bluetooth devices off while an agent’s ble request waits on the click, or while the chooser is open, refuses the request with nothing connected and no chip, and the device the browser granted is listed once it is back on', async (t) => {
  const page = await seven(t);
  const clicked = await started(page, 'ble request --all; echo "click off $?"');
  await page.until(() => window.clickItems().length === 1);
  await bleSwitch(page, false);
  await pressDeep(page, `${CLICK} [data-action="once"]`);
  const refused = await finished(page, clicked);
  assert.match(refused.stdout, /click off 1/);
  assert.match(refused.stderr, /ble: Bluetooth devices are off in SLICC's settings/);
  assert.deepEqual(await page.evaluate(() => window.bleLog.chooser), []);

  await bleSwitch(page, true);
  await page.evaluate(() => window.hold('chooser'));
  const choosing = await started(page, 'ble request --all; echo "chooser off $?"');
  await page.until(() => window.clickItems().length === 1);
  await pressDeep(page, `${CLICK} [data-action="once"]`);
  await page.until(() => window.bleLog.held.includes('chooser'));
  await bleSwitch(page, false);
  await page.evaluate(() => window.release('chooser'));
  const late = await finished(page, choosing);
  assert.match(late.stdout, /chooser off 1/);
  assert.match(late.stderr, /ble: Bluetooth devices are off in SLICC's settings/);
  assert.doesNotMatch(late.stdout, /Polar H10/);
  assert.deepEqual(await page.evaluate(() => window.bleLog.chooser), [
    { active: true, options: { acceptAllDevices: true } },
  ]);
  assert.equal(await page.evaluate(() => window.bleLog.connects), 0);

  await bleSwitch(page, true);
  const after = await asCone(page, 'ble list; echo "listed $?"');
  assert.match(after.stdout, /^ble1 {2}Polar H10$/m, after.stderr);
  assert.match(after.stdout, /listed 0/);
  assert.equal(await page.evaluate(() => window.bleConnected()), false);
  assert.deepEqual(await page.evaluate(() => window.chips()), []);
  assert.deepEqual(page.errors, []);
});
