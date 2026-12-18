import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ready, run, screen, shows } from './bios.mjs';
import { AGENT, asCone, finished, PINNED, seven, started } from './serial-fixture.mjs';
import { shoot } from './shots.mjs';

test('serial is installed with the base set and its kinds reach slicc-devices through seven’s hook: a typed request opens the chooser at once, and an open port shows a chip whose Close ends a follow read and later writes', async (t) => {
  const page = await seven(t);
  await run(page, 'serial --version; echo "version $?"; serial --help | head -1; echo "help $?"');
  await shows(page, 'version 0');
  assert.match(await screen(page), new RegExp(`\\b${PINNED.replaceAll('.', '\\.')}\\s+version 0`));
  await shows(page, 'serial - access serial ports via Web Serial');
  await shows(page, 'help 0');
  await run(page, 'command -v serial; serial list; echo "none $?"');
  await shows(page, '/usr/bin/serial');
  await shows(page, 'no granted serial ports');
  await shows(page, 'none 0');

  await run(page, 'serial request --vid 0x2e8a; echo "typed $?"');
  await shows(page, 'typed 0');
  assert.match(await screen(page), /serial1\s+0x2e8a:0x0005/);
  assert.deepEqual(await page.evaluate(() => window.serialLog.chooser), [
    { active: true, filters: [{ usbVendorId: 0x2e8a }] },
  ]);
  assert.deepEqual(await page.evaluate(() => window.clickItems()), []);

  await run(page, 'serial open serial1 --baud 115200; echo "opened $?"');
  await shows(page, 'opened 0');
  await page.until(() => window.chips().length === 1);
  const [chip] = await page.evaluate(() => window.chips());
  assert.match(chip, /Serial port open · serial1 · a terminal · \d+:\d\d/);
  await shoot(page, 'serial-live-chip');
  await run(
    page,
    'printf hi | serial write serial1; serial read serial1 --bytes 2; echo " read $?"'
  );
  await shows(page, '2 bytes written');
  await shows(page, 'hi read 0');
  await run(page, 'serial signals serial1 get; serial list; echo "listed $?"');
  await shows(page, 'cts=1 dcd=0 dsr=1 ri=0');
  await shows(page, 'listed 0');
  assert.match(await screen(page), /serial1\s+0x2e8a:0x0005 \[open\]/);
  await run(page, 'serial close serial1; echo "closed $?"');
  await shows(page, 'closed 0');
  await page.until(() => window.chips().length === 0);

  await run(page, 'serial open serial1; serial read serial1 --follow; echo "follow $?"');
  await page.until(() => window.chips().length === 1);
  await page.evaluate(() => window.feed('following-now'));
  await shows(page, 'following-now');
  await page.evaluate(() => window.deep('[data-surface="live"] [data-action="live-act"]').click());
  await shows(page, 'follow 0');
  await page.until(() => window.chips().length === 0);
  await run(page, 'printf x | serial write serial1; echo "after $?"');
  await shows(page, 'serial: serial1 was closed in SLICC');
  await shows(page, 'after 1');

  await run(page, 'serial open serial1; echo "again $?"');
  await shows(page, 'again 0');
  await page.until(() => window.chips().length === 1);
  await page.evaluate(() => window.unplug());
  await page.until(() => window.chips().length === 0);
  assert.equal(await page.evaluate(() => window.serialLog.closed), 3);
  assert.equal(await page.evaluate(() => window.prompted), 0);
  assert.deepEqual(page.errors, []);
});

test('a cone in dialout lists, opens and reads a port, but its writes and signal changes are refused before the page sees them, and sudo serial write works', async (t) => {
  const page = await seven(t);
  await page.evaluate(() => window.grant());
  const reads = await asCone(
    page,
    'id -nG; serial list; serial open serial1; serial signals serial1 get; serial read serial1 --timeout-ms 200; echo "reads $?"'
  );
  assert.match(reads.stdout, /\bdialout\b/, reads.stderr);
  assert.match(reads.stdout, /serial1\s+0x2e8a:0x0005/, reads.stderr);
  assert.match(reads.stdout, /cts=1 dcd=0 dsr=1 ri=0/, reads.stderr);
  assert.match(reads.stdout, /reads 0/, reads.stderr);

  const writes = await asCone(
    page,
    'printf hi | serial write serial1; echo "write $?"; serial signals serial1 set --dtr on; echo "set $?"'
  );
  assert.match(writes.stdout, /write 1/);
  assert.match(writes.stdout, /set 1/);
  assert.match(
    writes.stderr,
    /serial: serial\.write is not allowed for this user \(writes need root: sudo serial write serial1\)/
  );
  assert.match(writes.stderr, /serial: serial\.control is not allowed for this user/);
  assert.deepEqual(await page.evaluate(() => window.serialLog.set), []);

  await run(
    page,
    'echo \'NOPASSWD cone Cmnd *\' > /etc/sudoers.d/cone-serial && chmod 0440 /etc/sudoers.d/cone-serial; echo "rule $?"'
  );
  await shows(page, 'rule 0');
  const sudo = await asCone(
    page,
    'printf hi | sudo -n serial write serial1; sudo -n serial signals serial1 set --dtr on; serial read serial1 --bytes 2; echo " sudo $?"'
  );
  assert.match(sudo.stdout, /2 bytes written/, sudo.stderr);
  assert.match(sudo.stdout, /hi sudo 0/, sudo.stderr);
  assert.deepEqual(await page.evaluate(() => window.serialLog.set), [{ dataTerminalReady: true }]);
  assert.deepEqual(page.errors, []);
});

test('a typed serial request makes the port /dev/ttyUSB0, root:dialout 0640 with its by-id link; a cone cats it and the chip names the node, Serial ports off hangs the cat up, and the cone’s write is EACCES while sudo’s reaches the port', async (t) => {
  const page = await seven(t);
  await page.evaluate(() => window.choose({ usbVendorId: 0x0403, usbProductId: 0x6001 }));
  await run(page, 'serial request --vid 0x0403; echo "typed $?"');
  await shows(page, 'typed 0');
  await run(
    page,
    'for i in $(seq 100); do [ -c /dev/ttyUSB0 ] && break; sleep 0.1; done; ls -l /dev/ttyUSB0; readlink /dev/serial/by-id/usb-0403_6001-if00; serial list; echo "node $?"'
  );
  await shows(page, 'node 0');
  const shown = await screen(page);
  assert.match(shown, /crw-r----- 1 root dialout 188, 0 .*\/dev\/ttyUSB0/);
  assert.match(shown, /\.\.\/\.\.\/ttyUSB0/);
  assert.match(shown, /serial1\s+0x0403:0x6001\s+\/dev\/ttyUSB0/);
  assert.equal(await page.evaluate(() => window.serialLog.opened.length), 0);

  const reading = await started(page, 'cat /dev/ttyUSB0 > /tmp/node-read; echo "cat $?"', {
    user: 'cone',
    tag: AGENT,
  });
  await page.until(() => window.chips().length === 1);
  const [chip] = await page.evaluate(() => window.chips());
  assert.match(chip, /Serial port open · serial1 \(\/dev\/ttyUSB0\) · cone · \d+:\d\d/);
  await page.evaluate(() => window.feed('node-bytes'));
  const deadline = Date.now() + 60000;
  let read = '';
  while (!read.includes('node-bytes') && Date.now() < deadline) {
    read = (await asCone(page, 'cat /tmp/node-read')).stdout;
    if (!read.includes('node-bytes')) await new Promise((resolve) => setTimeout(resolve, 250));
  }
  assert.equal(read, 'node-bytes');
  await page.evaluate(() =>
    document.querySelector('slicc-app').model.switches.set('serial', false)
  );
  const hung = await finished(page, reading);
  assert.match(hung.stdout, /cat 0/, hung.stderr);
  await page.until(() => window.chips().length === 0);
  await page.evaluate(() => document.querySelector('slicc-app').model.switches.set('serial', true));

  const refused = await asCone(page, 'printf x > /dev/ttyUSB0; echo "write $?"');
  assert.match(refused.stdout, /write 1/);
  assert.match(refused.stderr, /\/dev\/ttyUSB0: Permission denied/);
  assert.equal(await page.evaluate(() => window.serialLog.opened.length), 1);
  await run(
    page,
    'echo \'NOPASSWD cone Cmnd *\' > /etc/sudoers.d/cone-node && chmod 0440 /etc/sudoers.d/cone-node; echo "rule $?"'
  );
  await shows(page, 'rule 0');
  const sudo = await asCone(
    page,
    `for i in $(seq 20); do sudo -n sh -c 'exec 3<>/dev/ttyUSB0 && printf hi >&3 && head -c 2 <&3' && break; sleep 0.25; done; echo " sudo $?"`
  );
  assert.match(sudo.stdout, /hi sudo 0/, sudo.stderr);
  assert.deepEqual(page.errors, []);
});

test('esptool is installed with the base set, a cone without sudo gets EACCES before the page sees it, and sudo esptool chip_id detects a fake ESP32 through esptool-js loaded lazily from the installed package', async (t) => {
  const page = await seven(t);
  await page.evaluate(() => window.grantEsp());
  await run(page, 'command -v esptool; esptool --version; echo "version $?"');
  await shows(page, '/usr/bin/esptool');
  await shows(page, 'version 0');
  assert.match(await screen(page), new RegExp(`\\b${PINNED.replaceAll('.', '\\.')}\\s+version 0`));

  const refused = await asCone(page, 'esptool --port serial1 chip_id; echo "cone $?"');
  assert.match(refused.stdout, /cone 1/);
  assert.match(
    refused.stderr,
    /esptool: serial\.esptool is not allowed for this user \(esptool needs root: sudo esptool --port serial1 chip_id\)/
  );
  assert.deepEqual(await page.evaluate(() => window.rom.seen), []);
  assert.deepEqual(await page.evaluate(() => window.esptoolLoads), []);

  await run(
    page,
    'echo \'NOPASSWD cone Cmnd *\' > /etc/sudoers.d/cone-esptool && chmod 0440 /etc/sudoers.d/cone-esptool; echo "rule $?"'
  );
  await shows(page, 'rule 0');
  const chip = await asCone(page, 'sudo -n esptool --port serial1 chip_id; echo "sudo $?"');
  assert.match(chip.stdout, /^Chip type: ESP32$/m, chip.stderr);
  assert.match(chip.stdout, /^MAC: 24:0a:c4:12:34:56$/m, chip.stderr);
  assert.match(chip.stdout, /sudo 0/, chip.stderr);
  assert.ok((await page.evaluate(() => window.rom.seen)).includes(0x08));

  const origin = await page.evaluate(() => location.origin);
  const loads = await page.evaluate(() => window.esptoolLoads);
  const bundle = loads.find((name) => name.includes('/esptool-js/'));
  assert.equal(
    bundle?.split('?')[0],
    `${origin}/node_modules/esptool-js/bundle.js`,
    JSON.stringify(loads)
  );
  assert.ok(
    loads.some((name) =>
      name.startsWith(`${origin}/node_modules/@ai-ecoverse/slicc-devices/page/esptool.mjs`)
    ),
    JSON.stringify(loads)
  );
  assert.equal(
    await page.evaluate((url) => fetch(url).then((r) => r.headers.get('x-served-from')), bundle),
    'opfs'
  );
  assert.deepEqual(page.errors, []);
});

test('a boot on an /etc/group without dialout adds it with gid 20 and puts every cone and scoop in it, and a scoop the agent adds joins it too', async (t) => {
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
  assert.ok(scoop.groups.includes(20), JSON.stringify(scoop));
  assert.ok(!scoop.groups.includes(27), JSON.stringify(scoop));
  await page.evaluate(() =>
    globalThis.sliccAgentSource().users.add({ name: 'cone-2', groups: [] })
  );
  await run(
    page,
    "grep -v '^dialout:' /etc/group > /tmp/group && cat /tmp/group > /etc/group; grep -c '^dialout:' /etc/group; echo \"gone $?\""
  );
  await shows(page, 'gone 1');

  await page.reload();
  await ready(page);
  const dialout = await page.evaluate(async () =>
    (await globalThis.sliccAgentSource().groups.list()).find((group) => group.name === 'dialout')
  );
  assert.equal(dialout?.gid, 20, JSON.stringify(dialout));
  assert.deepEqual([...dialout.members].sort(), ['cone', 'cone-2', 'scoop-site']);
  const ids = await asCone(page, 'id -nG');
  assert.match(ids.stdout, /\bdialout\b/);
  await assert.rejects(
    page.evaluate(() => globalThis.sliccAgentSource().groups.addMember('dialout', 'scoop-site')),
    /bios refuses the group dialout/
  );
  assert.deepEqual(page.errors, []);
});
