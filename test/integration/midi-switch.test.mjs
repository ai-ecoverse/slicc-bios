import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ready, run, screen, shows } from './bios.mjs';
import { asCone, finished, granted, midiSwitch, OFF, seven, started } from './midi-fixture.mjs';
import { shoot } from './shots.mjs';

test('the MIDI devices switch sits after Bluetooth devices, ends a midi receive and closes every open port when turned off, refuses every midi kind, survives a reload, and is in no kernel file', async (t) => {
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
  await granted(page);
  const opened = await asCone(page, 'midi open midi2; echo "cone $?"');
  assert.match(opened.stdout, /cone 0/, opened.stderr);
  await page.until(() => window.chips().length === 1);
  await run(page, 'midi receive midi1; echo "receive $?"');
  await page.until(() => window.listening() && window.chips().length === 2);
  await page.evaluate(() => window.play([0xb0, 0x07, 0x64]));
  await shows(page, 'b0 07 64');
  await midiSwitch(page, false);
  await shows(page, `midi: ${OFF}`);
  await shows(page, 'receive 1');
  assert.match(await screen(page), new RegExp(`b0 07 64[\\s\\S]*midi: ${OFF}[\\s\\S]*receive 1`));
  await page.until(() => window.chips().length === 0);
  assert.equal(await page.evaluate(() => window.inputOpen()), false);
  assert.equal(await page.evaluate(() => window.outputOpen()), false);
  assert.equal(await page.evaluate(() => window.listening()), false);

  await run(
    page,
    'midi list; echo "list off $?"; midi request; echo "request off $?"; midi open midi2; echo "open off $?"; midi close midi2; echo "close off $?"; midi receive midi1 --count 1; echo "receive off $?"; midi send midi2 --hex "90 3c 7f"; echo "send off $?"'
  );
  await shows(page, 'send off 1');
  const off = await screen(page);
  for (const name of ['list', 'request', 'open', 'close', 'receive', 'send'])
    assert.match(off, new RegExp(`midi: ${OFF}\\s+${name} off 1`));
  const agent = await asCone(page, 'midi request; echo "agent off $?"');
  assert.match(agent.stdout, /agent off 1/);
  assert.ok(agent.stderr.includes(OFF), agent.stderr);
  assert.equal(await page.evaluate(() => window.midiLog.requests.length), 1);
  assert.deepEqual(await page.evaluate(() => window.midiLog.played), []);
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
        .filter(({ key }) => ['serial', 'usb', 'hid', 'ble', 'midi'].includes(key))
    ),
    [
      { key: 'serial', label: 'Serial ports', on: true },
      { key: 'usb', label: 'USB devices', on: true },
      { key: 'hid', label: 'HID devices', on: true },
      { key: 'ble', label: 'Bluetooth devices', on: true },
      { key: 'midi', label: 'MIDI devices', on: false },
    ]
  );
  await page.evaluate(() => document.querySelector('slicc-app').show('settings'));
  await page.until(() => !!window.deep('[data-surface="switches"] [data-id="midi"]'));
  await shoot(page, 'midi-switch');
  await run(page, 'midi list; echo "still off $?"');
  await shows(page, 'still off 1');
  await midiSwitch(page, true);
  await run(page, 'midi request; echo "back on $?"');
  await shows(page, 'back on 0');
  assert.match(await screen(page), /midi2\s+out\s+Apple IAC Driver Bus 1\s+back on 0/);
  assert.deepEqual(page.errors, []);
});

test('turning MIDI devices off while midi request waits on the browser’s permission prompt refuses it with no ports, and back on a new request lists them', async (t) => {
  const page = await seven(t);
  await page.evaluate(() => window.hold('request'));
  const asking = await started(page, 'midi request; echo "pending $?"');
  await page.until(() => window.midiLog.held.includes('request'));
  await midiSwitch(page, false);
  await page.evaluate(() => window.release('request'));
  const refused = await finished(page, asking);
  assert.match(refused.stdout, /pending 1/);
  assert.doesNotMatch(refused.stdout, /IAC Driver/);
  assert.ok(refused.stderr.includes(OFF), refused.stderr);
  assert.deepEqual(await page.evaluate(() => window.clickItems()), []);

  await midiSwitch(page, true);
  const after = await asCone(page, 'midi list; echo "listed $?"; midi request; echo "asked $?"');
  assert.match(after.stderr, /midi: no MIDI ports \(midi request\)/);
  assert.match(after.stdout, /listed 0/);
  assert.match(after.stdout, /^midi1\tin\tApple IAC Driver Bus 1$/m, after.stderr);
  assert.match(after.stdout, /asked 0/);
  assert.equal(await page.evaluate(() => window.midiLog.requests.length), 2);
  assert.equal(await page.evaluate(() => window.midiLog.opens), 0);
  assert.deepEqual(await page.evaluate(() => window.chips()), []);
  assert.deepEqual(page.errors, []);
});

test('turning MIDI devices off while a midi open is still in flight closes the port again and refuses the open with no chip, and back on the port opens afresh', async (t) => {
  const page = await seven(t);
  await granted(page);
  await page.evaluate(() => window.hold('open output'));
  await run(page, 'midi open midi2; echo "pending $?"');
  await page.until(() => window.midiLog.held.includes('open output'));
  await midiSwitch(page, false);
  await page.evaluate(() => window.release('open output'));
  await shows(page, 'pending 1');
  const refusedScreen = await screen(page);
  const refusal = refusedScreen.indexOf(`midi: ${OFF}`);
  assert.ok(refusal >= 0, refusedScreen);
  assert.ok(refusedScreen.indexOf('pending 1', refusal) > refusal, refusedScreen);
  await page.until(() => !window.outputOpen());
  assert.equal(await page.evaluate(() => window.midiLog.opens), 1);
  assert.deepEqual(await page.evaluate(() => window.chips()), []);

  await midiSwitch(page, true);
  await run(page, 'midi open midi2; echo "fresh $?"');
  await shows(page, 'fresh 0');
  await page.until(() => window.chips().length === 1);
  assert.equal(await page.evaluate(() => window.midiLog.opens), 2);
  assert.equal(await page.evaluate(() => window.outputOpen()), true);
  assert.deepEqual(page.errors, []);
});

test('turning MIDI devices off after a timed midi send clears what the output scheduled, so nothing plays once the switch is off', async (t) => {
  const page = await seven(t);
  await granted(page);
  const at = await page.evaluate(() => Math.round(performance.now() + 4900));
  await run(
    page,
    `{ printf '%s\\n' '{"kind":"midi.send","handle":"midi2","timestamp":${at}}'; printf '\\220\\074\\177'; } | cat > /dev/embedder; echo "timed $?"`
  );
  await shows(page, 'timed 0');
  assert.deepEqual(await page.evaluate(() => window.midiLog.scheduled), [
    { bytes: [0x90, 0x3c, 0x7f], timestamp: at },
  ]);
  await page.until(() => window.chips().length === 1);
  await midiSwitch(page, false);
  await page.until(() => window.midiLog.cleared > 0 && window.chips().length === 0);
  assert.deepEqual(await page.evaluate(() => window.midiLog.scheduled), []);
  assert.equal(await page.evaluate(() => window.outputOpen()), false);
  await page.until((at) => performance.now() > at + 500, at);
  assert.deepEqual(await page.evaluate(() => window.midiLog.played), []);
  assert.deepEqual(page.errors, []);
});
