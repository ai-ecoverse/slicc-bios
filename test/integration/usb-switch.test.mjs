import assert from 'node:assert/strict';
import { test } from 'node:test';
import { pressDeep, ready, run, screen, shows } from './bios.mjs';
import { shoot } from './shots.mjs';
import { asCone, CLICK, finished, seven, started } from './usb-fixture.mjs';

const usbSwitch = (page, on) =>
  page.evaluate((on) => document.querySelector('slicc-app').model.switches.set('usb', on), on);

test('the USB devices switch sits after Serial ports and before HID, Bluetooth and MIDI devices, closes every open device when turned off, refuses every usb kind before the chooser, survives a reload, and is in no kernel file', async (t) => {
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
  await run(page, 'usb open usb1; echo "opened $?"');
  await shows(page, 'opened 0');
  await page.until(() => window.chips().length === 1);
  await usbSwitch(page, false);
  await page.until(() => window.chips().length === 0);
  assert.equal(await page.evaluate(() => window.usbLog.closed), 1);
  assert.equal(await page.evaluate(() => window.usbOpen()), false);

  await run(
    page,
    'usb list; echo "list off $?"; usb request; echo "request off $?"; usb open usb1; echo "open off $?"; usb control-in usb1 1; echo "control off $?"; printf x | usb transfer-out usb1 1; echo "out off $?"'
  );
  await shows(page, 'out off 1');
  const off = await screen(page);
  for (const name of ['list', 'request', 'open', 'control', 'out'])
    assert.match(off, new RegExp(`usb: USB devices are off in SLICC's settings\\s+${name} off 1`));
  const agent = await asCone(page, 'usb request; echo "agent off $?"');
  assert.match(agent.stdout, /agent off 1/);
  assert.match(agent.stderr, /USB devices are off in SLICC's settings/);
  assert.deepEqual(await page.evaluate(() => window.usbLog.chooser), []);
  assert.deepEqual(await page.evaluate(() => window.clickItems()), []);
  assert.equal(await page.evaluate(() => window.usbLog.opened), 1);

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
        .filter(({ key }) => key === 'serial' || key === 'usb')
    ),
    [
      { key: 'serial', label: 'Serial ports', on: true },
      { key: 'usb', label: 'USB devices', on: false },
    ]
  );
  await page.evaluate(() => document.querySelector('slicc-app').show('settings'));
  await page.until(() => !!window.deep('[data-surface="switches"] [data-id="usb"]'));
  await shoot(page, 'usb-switch');
  await run(page, 'usb list; echo "still off $?"');
  await shows(page, 'still off 1');
  await usbSwitch(page, true);
  await run(page, 'usb list; echo "back on $?"');
  await shows(page, 'back on 0');
  assert.deepEqual(page.errors, []);
});

test('turning USB devices off while a usb open is still in flight closes the device again and refuses the open with no chip, and after turning it back on the device is listed closed and opens afresh', async (t) => {
  const page = await seven(t);
  await page.evaluate(() => window.grant());
  await page.evaluate(() => window.hold('open'));
  await run(page, 'usb open usb1; echo "pending $?"');
  await page.until(() => window.usbLog.held.includes('open'));
  await usbSwitch(page, false);
  await page.evaluate(() => window.release('open'));
  await shows(page, 'pending 1');
  const refusedScreen = await screen(page);
  const refusal = refusedScreen.indexOf("usb: USB devices are off in SLICC's settings");
  assert.ok(refusal >= 0, refusedScreen);
  assert.ok(refusedScreen.indexOf('pending 1', refusal) > refusal, refusedScreen);
  await page.until(() => window.usbLog.closed === 1);
  assert.equal(await page.evaluate(() => window.usbLog.opened), 1);
  assert.equal(await page.evaluate(() => window.usbOpen()), false);
  assert.deepEqual(await page.evaluate(() => window.chips()), []);

  await usbSwitch(page, true);
  await run(
    page,
    'usb list; usb transfer-in usb1 2 8; echo "read $?"; usb open usb1; echo "fresh $?"'
  );
  await shows(page, 'fresh 0');
  const shown = await screen(page);
  assert.match(
    shown,
    /usb1\s+0x2341:0x0043\s+Arduino LLC Arduino Uno serial=UNO1\s+usb: usb1 is not open \(usb open usb1\)\s+read 1/
  );
  assert.doesNotMatch(shown, /\[open\]/);
  await page.until(() => window.chips().length === 1);
  assert.equal(await page.evaluate(() => window.usbLog.opened), 2);
  assert.deepEqual(page.errors, []);
});

test('turning USB devices off while an agent’s usb request waits on the click, or while the chooser is open, refuses the request with nothing opened and no chip, and the device the browser granted is listed closed once it is back on', async (t) => {
  const page = await seven(t);
  const clicked = await started(page, 'usb request; echo "click off $?"');
  await page.until(() => window.clickItems().length === 1);
  await usbSwitch(page, false);
  await pressDeep(page, `${CLICK} [data-action="once"]`);
  const refused = await finished(page, clicked);
  assert.match(refused.stdout, /click off 1/);
  assert.match(refused.stderr, /usb: USB devices are off in SLICC's settings/);
  assert.deepEqual(await page.evaluate(() => window.usbLog.chooser), []);

  await usbSwitch(page, true);
  await page.evaluate(() => window.hold('chooser'));
  const choosing = await started(page, 'usb request; echo "chooser off $?"');
  await page.until(() => window.clickItems().length === 1);
  await pressDeep(page, `${CLICK} [data-action="once"]`);
  await page.until(() => window.usbLog.held.includes('chooser'));
  await usbSwitch(page, false);
  await page.evaluate(() => window.release('chooser'));
  const late = await finished(page, choosing);
  assert.match(late.stdout, /chooser off 1/);
  assert.match(late.stderr, /usb: USB devices are off in SLICC's settings/);
  assert.doesNotMatch(late.stdout, /usb1\s+0x2341/);
  assert.deepEqual(await page.evaluate(() => window.usbLog.chooser), [
    { active: true, filters: [] },
  ]);
  assert.equal(await page.evaluate(() => window.usbLog.opened), 0);

  await usbSwitch(page, true);
  const after = await asCone(page, 'usb list; usb transfer-in usb1 2 8; echo "read $?"');
  assert.match(after.stdout, /^usb1\s+0x2341:0x0043\s+Arduino LLC Arduino Uno serial=UNO1$/m);
  assert.doesNotMatch(after.stdout, /\[open\]/);
  assert.match(after.stdout, /read 1/);
  assert.match(after.stderr, /usb: usb1 is not open \(usb open usb1\)/);
  assert.equal(await page.evaluate(() => window.usbOpen()), false);
  assert.deepEqual(await page.evaluate(() => window.chips()), []);
  assert.deepEqual(page.errors, []);
});
