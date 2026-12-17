import assert from 'node:assert/strict';
import { test } from 'node:test';
import { pressDeep, ready, run, screen, shows } from './bios.mjs';
import { shoot } from './shots.mjs';
import { asCone, CLICK, finished, PINNED, seven, started } from './usb-fixture.mjs';

test('usb is installed with the base set, a cone in plugdev lists and requests a device typed in a terminal with the chooser opening at once, and an open device shows a chip whose Close closes it, as unplugging does', async (t) => {
  const page = await seven(t);
  await run(page, 'command -v usb; usb --version; echo "version $?"');
  await shows(page, '/usr/bin/usb');
  await shows(page, 'version 0');
  assert.match(await screen(page), new RegExp(`\\b${PINNED.replaceAll('.', '\\.')}\\s+version 0`));

  await run(
    page,
    'sudo -u cone id -nG; sudo -u cone usb list; sudo -u cone usb request --vid 0x2341; echo "typed $?"'
  );
  await shows(page, 'typed 0');
  const typed = await screen(page);
  assert.match(typed, /\bplugdev\b/);
  assert.match(typed, /no granted USB devices/);
  assert.match(typed, /usb1\s+0x2341:0x0043\s+Arduino LLC Arduino Uno serial=UNO1\s+typed 0/);
  assert.deepEqual(await page.evaluate(() => window.usbLog.chooser), [
    { active: true, filters: [{ vendorId: 0x2341 }] },
  ]);
  assert.deepEqual(await page.evaluate(() => window.clickItems()), []);

  const listed = await asCone(page, 'usb list; echo "listed $?"');
  assert.match(listed.stdout, /usb1\s+0x2341:0x0043\s+Arduino LLC Arduino Uno/, listed.stderr);
  assert.match(listed.stdout, /listed 0/);

  await run(page, 'usb open usb1; echo "opened $?"');
  await shows(page, 'opened 0');
  await page.until(() => window.chips().length === 1);
  const [chip] = await page.evaluate(() => window.chips());
  assert.match(
    chip,
    /USB device open · usb1 \(0x2341:0x0043 Arduino Uno\) · a terminal · \d+:\d\d/
  );
  await shoot(page, 'usb-live-chip');
  await page.evaluate(() => window.deep('[data-surface="live"] [data-action="live-act"]').click());
  await page.until(() => window.chips().length === 0);
  assert.equal(await page.evaluate(() => window.usbOpen()), false);
  await run(page, 'usb transfer-in usb1 2 8; echo "after $?"');
  await shows(page, 'usb: usb1 was closed in SLICC');
  await shows(page, 'after 1');

  await run(page, 'usb open usb1; echo "again $?"');
  await shows(page, 'again 0');
  await page.until(() => window.chips().length === 1);
  await page.evaluate(() => window.unplug());
  await page.until(() => window.chips().length === 0);
  assert.equal(await page.evaluate(() => window.usbLog.closed), 2);
  assert.equal(await page.evaluate(() => window.prompted), 0);
  assert.deepEqual(page.errors, []);
});

test('an agent’s usb request shows one click item, Choose… opens the chooser inside that click, and Cancel refuses with no USB device was chosen', async (t) => {
  const page = await seven(t);
  const chosen = await started(page, 'usb request; echo "agent $?"');
  await page.until(() => window.clickItems().length === 1);
  const [item] = await page.evaluate(() => window.clickItems());
  assert.equal(item.subject, 'device');
  assert.equal(item.what, 'usb');
  assert.equal(item.here, true);
  assert.equal(item.title, 'Choose a USB device');
  assert.equal(
    item.body,
    "The agent cone:cone wants to use a USB device. Click Choose, then pick it in the browser's list."
  );
  assert.equal(item.action, 'Choose…');
  assert.equal(item.requester.kind, 'agent');
  assert.equal(item.expiresAt - item.createdAt, 300000);
  assert.deepEqual(await page.evaluate(() => window.usbLog.chooser), []);
  await shoot(page, 'usb-click-item');
  await pressDeep(page, `${CLICK} [data-action="once"]`);
  const result = await finished(page, chosen);
  assert.match(result.stdout, /usb1\s+0x2341:0x0043/, result.stderr);
  assert.match(result.stdout, /agent 0/);
  assert.match(result.stderr, /usb: waiting for a click in SLICC's tab: choose a USB device/);
  assert.deepEqual(await page.evaluate(() => window.usbLog.chooser), [
    { active: true, filters: [] },
  ]);
  await page.until(() => window.clickItems().length === 0);

  const cancelled = await started(page, 'usb request; echo "cancelled $?"');
  await page.until(() => window.clickItems().length === 1);
  await pressDeep(page, `${CLICK} [data-action="deny"]`);
  const refused = await finished(page, cancelled);
  assert.match(refused.stdout, /cancelled 1/);
  assert.match(refused.stderr, /usb: no USB device was chosen/);
  assert.equal(await page.evaluate(() => window.usbLog.chooser.length), 1);
  assert.equal(await page.evaluate(() => window.prompted), 0);
  assert.deepEqual(page.errors, []);
});

test('a cone in plugdev opens, claims and reads a device, its transfer-out and control-in are EACCES before the page sees them, and sudo usb transfer-out acts on the cone’s own claim', async (t) => {
  const page = await seven(t);
  await page.evaluate(() => window.grant());
  const reads = await asCone(
    page,
    'id -nG; usb open usb1; usb claim usb1 0; usb transfer-in usb1 2 8; echo "reads $?"'
  );
  assert.match(reads.stdout, /\bplugdev\b/, reads.stderr);
  assert.match(reads.stdout, /6f 6b\nreads 0/, reads.stderr);
  assert.deepEqual(await page.evaluate(() => window.usbLog.claimed), [0]);

  const writes = await asCone(
    page,
    'printf ab | usb transfer-out usb1 1; echo "out $?"; usb control-in usb1 3 --request 1; echo "control $?"'
  );
  assert.match(writes.stdout, /out 1/);
  assert.match(writes.stdout, /control 1/);
  assert.match(writes.stderr, /usb: usb\.transfer\.out is not allowed for this user/);
  assert.match(writes.stderr, /usb: usb\.control is not allowed for this user/);
  assert.deepEqual(await page.evaluate(() => window.usbLog.out), []);
  assert.deepEqual(await page.evaluate(() => window.usbLog.control), []);

  await run(page, 'printf x | usb transfer-out usb1 1; echo "root $?"');
  await shows(page, 'root 1');
  assert.match(await screen(page), /usb: usb1 is claimed by agent:cone:cone/);

  await run(
    page,
    'echo \'NOPASSWD cone Cmnd *\' > /etc/sudoers.d/cone-usb && chmod 0440 /etc/sudoers.d/cone-usb; echo "rule $?"'
  );
  await shows(page, 'rule 0');
  const sudo = await asCone(
    page,
    'printf ab | sudo -n usb transfer-out usb1 1; sudo -n usb control-in usb1 3 --request 1; usb transfer-in usb1 2 8; echo "sudo $?"'
  );
  assert.match(sudo.stdout, /2 bytes written\n01 02 03\n61 62\nsudo 0/, sudo.stderr);
  assert.deepEqual(await page.evaluate(() => window.usbLog.out), [[1, [0x61, 0x62]]]);
  assert.equal(await page.evaluate(() => window.usbLog.control.length), 1);
  assert.deepEqual(page.errors, []);
});

test('a cone in plugdev that opened and claimed a device gets EACCES for usb select-config, clear-halt and reset before the device sees them, and sudo reaches the device with each', async (t) => {
  const page = await seven(t);
  await page.evaluate(() => window.grant());
  const claimed = await asCone(page, 'usb open usb1; usb claim usb1 0; echo "claimed $?"');
  assert.match(claimed.stdout, /claimed 0/, claimed.stderr);
  assert.deepEqual(await page.evaluate(() => window.usbLog.claimed), [0]);

  const refused = await asCone(
    page,
    'usb select-config usb1 1; echo "select $?"; usb clear-halt usb1 out 1; echo "halt $?"; usb reset usb1; echo "reset $?"'
  );
  assert.match(refused.stdout, /select 1\nhalt 1\nreset 1/, refused.stderr);
  assert.match(
    refused.stderr,
    /usb: usb\.select is not allowed for this user \(needs root: sudo usb select-config usb1 1\)/
  );
  assert.match(
    refused.stderr,
    /usb: usb\.clear-halt is not allowed for this user \(needs root: sudo usb clear-halt usb1 out 1\)/
  );
  assert.match(
    refused.stderr,
    /usb: usb\.reset is not allowed for this user \(needs root: sudo usb reset usb1\)/
  );
  assert.deepEqual(await page.evaluate(() => window.usbLog.selected), []);
  assert.deepEqual(await page.evaluate(() => window.usbLog.halted), []);
  assert.equal(await page.evaluate(() => window.usbLog.reset), 0);

  await run(
    page,
    'echo \'NOPASSWD cone Cmnd *\' > /etc/sudoers.d/cone-usb && chmod 0440 /etc/sudoers.d/cone-usb; echo "rule $?"'
  );
  await shows(page, 'rule 0');
  const sudo = await asCone(
    page,
    'sudo -n usb select-config usb1 1; echo "select $?"; sudo -n usb clear-halt usb1 out 1; echo "halt $?"; sudo -n usb reset usb1; echo "reset $?"'
  );
  assert.match(sudo.stdout, /select 0\nhalt 0\nreset 0/, sudo.stderr);
  assert.deepEqual(await page.evaluate(() => window.usbLog.selected), [1]);
  assert.deepEqual(await page.evaluate(() => window.usbLog.halted), [['out', 1]]);
  assert.equal(await page.evaluate(() => window.usbLog.reset), 1);
  assert.equal(await page.evaluate(() => window.usbOpen()), true);
  assert.deepEqual(page.errors, []);
});

test('a boot on an /etc/group without plugdev adds it with gid 46 and puts every cone and scoop in it, and a scoop the agent adds joins it too', async (t) => {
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
  assert.ok(scoop.groups.includes(46), JSON.stringify(scoop));
  assert.ok(!scoop.groups.includes(27), JSON.stringify(scoop));
  await page.evaluate(() =>
    globalThis.sliccAgentSource().users.add({ name: 'cone-2', groups: [] })
  );
  await run(
    page,
    "grep -v '^plugdev:' /etc/group > /tmp/group && cat /tmp/group > /etc/group; grep -c '^plugdev:' /etc/group; echo \"gone $?\""
  );
  await shows(page, 'gone 1');

  await page.reload();
  await ready(page);
  const plugdev = await page.evaluate(async () =>
    (await globalThis.sliccAgentSource().groups.list()).find((group) => group.name === 'plugdev')
  );
  assert.equal(plugdev?.gid, 46, JSON.stringify(plugdev));
  assert.deepEqual([...plugdev.members].sort(), ['cone', 'cone-2', 'scoop-site']);
  const ids = await asCone(page, 'id -nG');
  assert.match(ids.stdout, /\bplugdev\b/);
  await assert.rejects(
    page.evaluate(() => globalThis.sliccAgentSource().groups.addMember('plugdev', 'scoop-site')),
    /bios refuses the group plugdev/
  );
  assert.deepEqual(page.errors, []);
});
