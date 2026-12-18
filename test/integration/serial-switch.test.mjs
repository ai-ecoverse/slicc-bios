import assert from 'node:assert/strict';
import { test } from 'node:test';
import { pressDeep, ready, run, screen, shows } from './bios.mjs';
import { AGENT, asCone, finished, seven, started } from './serial-fixture.mjs';
import { shoot } from './shots.mjs';

const CLICK = 'dialog[data-kind="click"]';

const serialSwitch = (page, on) =>
  page.evaluate((on) => document.querySelector('slicc-app').model.switches.set('serial', on), on);

const anyOpen = (page) =>
  page.evaluate(async () =>
    (await navigator.serial.getPorts()).some((port) => port.isOpen === true)
  );

test('an agent’s serial request shows one click item, Choose… opens the chooser inside that click, Cancel refuses with no serial port was chosen, and no other prompt appears', async (t) => {
  const page = await seven(t);
  const chosen = await started(page, 'serial request; echo "agent $?"', {
    user: 'cone',
    tag: AGENT,
  });
  await page.until(() => window.clickItems().length === 1);
  const [item] = await page.evaluate(() => window.clickItems());
  assert.equal(item.subject, 'device');
  assert.equal(item.what, 'serial');
  assert.equal(item.here, true);
  assert.equal(item.title, 'Choose a serial port');
  assert.equal(
    item.body,
    "The agent cone:cone wants to use a serial port. Click Choose, then pick it in the browser's list."
  );
  assert.equal(item.action, 'Choose…');
  assert.equal(item.requester.kind, 'agent');
  assert.equal(item.expiresAt - item.createdAt, 300000);
  assert.deepEqual(await page.evaluate(() => window.serialLog.chooser), []);
  await shoot(page, 'serial-click-item');
  await pressDeep(page, `${CLICK} [data-action="once"]`);
  const result = await finished(page, chosen);
  assert.match(result.stdout, /serial1\s+0x2e8a:0x0005/, result.stderr);
  assert.match(result.stdout, /agent 0/);
  assert.match(result.stderr, /serial: waiting for a click in SLICC's tab: choose a serial port/);
  assert.deepEqual(await page.evaluate(() => window.serialLog.chooser), [
    { active: true, filters: [] },
  ]);
  await page.until(() => window.clickItems().length === 0);

  const cancelled = await started(page, 'serial request; echo "cancelled $?"', {
    user: 'cone',
    tag: AGENT,
  });
  await page.until(() => window.clickItems().length === 1);
  await pressDeep(page, `${CLICK} [data-action="deny"]`);
  const refused = await finished(page, cancelled);
  assert.match(refused.stdout, /cancelled 1/);
  assert.match(refused.stderr, /serial: no serial port was chosen/);
  assert.equal(await page.evaluate(() => window.serialLog.chooser.length), 1);

  const resting = await asCone(page, 'serial request; echo "resting $?"');
  assert.match(resting.stdout, /resting 1/);
  assert.match(resting.stderr, /serial: no serial port was chosen/);
  await page.until(() => window.clickItems().length === 0);
  assert.equal(await page.evaluate(() => window.prompted), 0);
  assert.deepEqual(page.errors, []);
});

test('the Serial ports switch sits beside capture’s, closes every open port when turned off, refuses every serial kind before the chooser, survives a reload, and is in no kernel file', async (t) => {
  const page = await seven(t);
  assert.deepEqual(
    await page.evaluate(() => document.querySelector('slicc-app').model.switches.list()),
    [
      { key: 'camera', label: 'Camera', on: true },
      { key: 'microphone', label: 'Microphone', on: true },
      { key: 'screen', label: 'Screen', on: true },
      { key: 'remote-browser', label: 'Browser control from linked devices', on: true },
      { key: 'serial', label: 'Serial ports', on: true },
      { key: 'usb', label: 'USB devices', on: true },
      { key: 'hid', label: 'HID devices', on: true },
      { key: 'ble', label: 'Bluetooth devices', on: true },
      { key: 'midi', label: 'MIDI devices', on: true },
      { key: 'previews', label: 'Public previews', on: true },
    ]
  );
  await page.evaluate(() => window.grant());
  await run(page, 'serial open serial1; echo "opened $?"');
  await shows(page, 'opened 0');
  await page.until(() => window.chips().length === 1);
  await page.evaluate(() =>
    document.querySelector('slicc-app').model.switches.set('serial', false)
  );
  await page.until(() => window.chips().length === 0);
  assert.equal(await page.evaluate(() => window.serialLog.closed), 1);

  await run(page, 'serial list; echo "list off $?"; serial request; echo "request off $?"');
  await shows(page, "serial: serial ports are off in SLICC's settings");
  await shows(page, 'list off 1');
  await shows(page, 'request off 1');
  const agent = await asCone(page, 'serial request; echo "agent off $?"');
  assert.match(agent.stdout, /agent off 1/);
  assert.match(agent.stderr, /serial ports are off in SLICC's settings/);
  assert.deepEqual(await page.evaluate(() => window.serialLog.chooser), []);
  assert.deepEqual(await page.evaluate(() => window.clickItems()), []);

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
        .find(({ key }) => key === 'serial')
    ),
    { key: 'serial', label: 'Serial ports', on: false }
  );
  await page.evaluate(() => document.querySelector('slicc-app').show('settings'));
  await page.until(() => !!window.deep('[data-surface="switches"] [data-id="serial"]'));
  await shoot(page, 'serial-switch');
  await run(page, 'serial list; echo "still off $?"');
  await shows(page, 'still off 1');
  assert.deepEqual(page.errors, []);
});

test('turning Serial ports off while a serial open is still in flight closes the port again and refuses the open, and after turning it back on the port is listed closed with nothing buffered', async (t) => {
  const page = await seven(t);
  await page.evaluate(() => window.grant());
  await page.evaluate(() => window.hold('open'));
  await run(page, 'serial open serial1; echo "pending $?"');
  await page.until(() => window.serialLog.held.includes('open'));
  await serialSwitch(page, false);
  await page.evaluate(() => window.release('open'));
  await shows(page, "serial: serial ports are off in SLICC's settings");
  await shows(page, 'pending 1');
  assert.equal(await page.evaluate(() => window.serialLog.opened.length), 1);
  assert.equal(await anyOpen(page), false);
  assert.equal(await page.evaluate(() => window.feed('stale-bytes')), undefined);
  assert.deepEqual(await page.evaluate(() => window.chips()), []);

  await serialSwitch(page, true);
  await run(
    page,
    'serial list; serial read serial1 --timeout-ms 200 --hex; echo "read $?"; serial open serial1; serial read serial1 --timeout-ms 300 --hex; echo "fresh $?"'
  );
  await shows(page, 'fresh 0');
  const shown = await screen(page);
  assert.match(shown, /serial1\s+0x2e8a:0x0005\s+\/dev\/ttyACM0\s+serial: serial1 is not open/);
  assert.match(shown, /read 1/);
  assert.match(shown, /fresh 0/);
  assert.doesNotMatch(shown, /stale|73 74 61 6c 65/);
  assert.deepEqual(page.errors, []);
});

test('turning Serial ports off while an agent’s serial request waits on the click, or while the chooser is open, refuses the request with nothing opened or buffered, and the port the browser granted is listed closed once it is back on', async (t) => {
  const page = await seven(t);
  const clicked = await started(page, 'serial request; echo "click off $?"', {
    user: 'cone',
    tag: AGENT,
  });
  await page.until(() => window.clickItems().length === 1);
  await serialSwitch(page, false);
  await pressDeep(page, `${CLICK} [data-action="once"]`);
  const refused = await finished(page, clicked);
  assert.match(refused.stdout, /click off 1/);
  assert.match(refused.stderr, /serial: serial ports are off in SLICC's settings/);
  assert.deepEqual(await page.evaluate(() => window.serialLog.chooser), []);

  await serialSwitch(page, true);
  await page.evaluate(() => window.hold('chooser'));
  const choosing = await started(page, 'serial request; echo "chooser off $?"', {
    user: 'cone',
    tag: AGENT,
  });
  await page.until(() => window.clickItems().length === 1);
  await pressDeep(page, `${CLICK} [data-action="once"]`);
  await page.until(() => window.serialLog.held.includes('chooser'));
  await serialSwitch(page, false);
  await page.evaluate(() => window.release('chooser'));
  const late = await finished(page, choosing);
  assert.match(late.stdout, /chooser off 1/);
  assert.match(late.stderr, /serial: serial ports are off in SLICC's settings/);
  assert.doesNotMatch(late.stdout, /serial1\s+0x2e8a/);
  assert.deepEqual(await page.evaluate(() => window.serialLog.chooser), [
    { active: true, filters: [] },
  ]);
  assert.equal(await page.evaluate(() => window.serialLog.opened.length), 0);

  await serialSwitch(page, true);
  const after = await asCone(
    page,
    'serial list; serial read serial1 --timeout-ms 200; echo "read $?"'
  );
  assert.match(after.stdout, /^serial1\s+0x2e8a:0x0005(\s+\/dev\/ttyACM0)?$/m);
  assert.doesNotMatch(after.stdout, /\[open\]/);
  assert.match(after.stdout, /read 1/);
  assert.match(after.stderr, /serial: serial1 is not open/);
  assert.equal(await anyOpen(page), false);
  assert.deepEqual(await page.evaluate(() => window.chips()), []);
  assert.deepEqual(page.errors, []);
});
