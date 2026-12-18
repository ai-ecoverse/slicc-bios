import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ready, run, screen, shows } from './bios.mjs';
import {
  asCone,
  finished,
  granted,
  midiSwitch,
  OFF,
  PINNED,
  seven,
  started,
} from './midi-fixture.mjs';
import { shoot } from './shots.mjs';

const WAITING = "midi: waiting for the browser's MIDI permission prompt in SLICC's tab";

test('midi is installed with the base set, a cone in audio requests access and lists the ports with no click item, whether typed or the agent’s, and its midi receive gets a message from the port', async (t) => {
  const page = await seven(t);
  await run(page, 'command -v midi; midi --version; echo "version $?"');
  await shows(page, '/usr/bin/midi');
  await shows(page, 'version 0');
  assert.match(await screen(page), new RegExp(`\\b${PINNED.replaceAll('.', '\\.')}\\s+version 0`));

  await run(
    page,
    'sudo -u cone id -nG; sudo -u cone midi list; echo "before $?"; sudo -u cone midi request; echo "typed $?"'
  );
  await shows(page, 'typed 0');
  const typed = await screen(page);
  assert.match(typed, /\baudio\b/);
  assert.match(typed, /midi: no MIDI ports \(midi request\)\s+before 0/);
  assert.match(typed, /midi1\s+in\s+Apple IAC Driver Bus 1\s+midi2\s+out\s+Apple IAC Driver Bus 1/);
  assert.ok(typed.includes(WAITING), typed);
  assert.equal(await page.evaluate(() => window.midiLog.requests.length), 1);
  assert.equal(await page.evaluate(() => window.midiLog.requests[0].sysex), false);
  assert.deepEqual(await page.evaluate(() => window.clickItems()), []);

  const agent = await asCone(page, 'midi request --sysex; echo "agent $?"; midi list');
  assert.match(agent.stdout, /agent 0/, agent.stderr);
  assert.match(agent.stdout, /^midi1\tin\tApple IAC Driver Bus 1$/m);
  assert.match(agent.stdout, /^midi2\tout\tApple IAC Driver Bus 1$/m);
  assert.ok(agent.stderr.includes(WAITING), agent.stderr);
  assert.deepEqual(await page.evaluate(() => window.midiLog.requests.map(({ sysex }) => sysex)), [
    false,
    true,
  ]);
  assert.deepEqual(await page.evaluate(() => window.clickItems()), []);

  const receiving = await started(page, 'midi receive midi1 --count 1; echo "received $?"');
  await page.until(() => window.listening());
  await page.evaluate(() => window.play([0x90, 0x3c, 0x7f]));
  const received = await finished(page, receiving);
  assert.match(received.stdout, /^90 3c 7f\nreceived 0$/m, received.stderr);
  assert.deepEqual(await page.evaluate(() => window.clickItems()), []);
  assert.equal(await page.evaluate(() => window.prompted), 0);
  assert.deepEqual(page.errors, []);
});

test('a cone in audio gets EACCES on midi send before the page sees it, and sudo -n midi send plays', async (t) => {
  const page = await seven(t);
  await granted(page);
  const sent = await asCone(page, 'midi send midi2 --hex "90 3c 7f"; echo "send $?"');
  assert.match(sent.stdout, /send 1/);
  assert.match(sent.stderr, /midi: midi\.send is not allowed for this user/);
  assert.deepEqual(await page.evaluate(() => window.midiLog.played), []);
  assert.equal(await page.evaluate(() => window.midiLog.opens), 0);

  await run(
    page,
    'echo \'NOPASSWD cone Cmnd *\' > /etc/sudoers.d/cone-midi && chmod 0440 /etc/sudoers.d/cone-midi; echo "rule $?"'
  );
  await shows(page, 'rule 0');
  const sudo = await asCone(
    page,
    'printf \'\\220\\074\\177\' | sudo -n midi send midi2; echo "sudo $?"'
  );
  assert.match(sudo.stdout, /sudo 0/, sudo.stderr);
  assert.deepEqual(await page.evaluate(() => window.midiLog.played), [[0x90, 0x3c, 0x7f]]);
  assert.deepEqual(page.errors, []);
});

test('an open MIDI port shows a chip whose Close closes it and ends a midi receive on it, and unplugging the port takes its chip away', async (t) => {
  const page = await seven(t);
  await granted(page);
  await run(page, 'midi open midi2; echo "opened $?"');
  await shows(page, 'opened 0');
  await page.until(() => window.chips().length === 1);
  const [chip] = await page.evaluate(() => window.chips());
  assert.match(chip, /MIDI port open · midi2 \(IAC Driver Bus 1\) · a terminal · \d+:\d\d/);
  await shoot(page, 'midi-live-chip');
  await page.evaluate(() => window.deep('[data-surface="live"] [data-action="live-act"]').click());
  await page.until(() => window.chips().length === 0);
  assert.equal(await page.evaluate(() => window.outputOpen()), false);

  const receiving = await started(page, 'midi receive midi1; echo "receive $?"');
  await page.until(() => window.listening() && window.chips().length === 1);
  const [receiveChip] = await page.evaluate(() => window.chips());
  assert.match(receiveChip, /MIDI port open · midi1 \(IAC Driver Bus 1\) · cone · \d+:\d\d/);
  await page.evaluate(() => window.deep('[data-surface="live"] [data-action="live-act"]').click());
  const ended = await finished(page, receiving);
  assert.match(ended.stdout, /receive 1/);
  assert.match(ended.stderr, /midi: midi1 was closed in SLICC/);
  await page.until(() => window.chips().length === 0);
  assert.equal(await page.evaluate(() => window.inputOpen()), false);
  assert.equal(await page.evaluate(() => window.listening()), false);

  await run(page, 'midi open midi2; echo "again $?"');
  await shows(page, 'again 0');
  await page.until(() => window.chips().length === 1);
  await page.evaluate(() => window.unplug());
  await page.until(() => window.chips().length === 0);
  assert.equal(await page.evaluate(() => window.prompted), 0);
  assert.deepEqual(page.errors, []);
});

test('the chip goes when a midi receive ends, whether interrupted or by --count, and the next receive on that input shows it again, ended by Close or by the switch', async (t) => {
  const page = await seven(t);
  await granted(page);
  const interrupted = await started(page, 'midi receive midi1; echo "interrupted $?"');
  await page.until(() => window.listening() && window.chips().length === 1);
  const [chip] = await page.evaluate(() => window.chips());
  assert.match(chip, /MIDI port open · midi1 \(IAC Driver Bus 1\) · cone · \d+:\d\d/);
  await page.evaluate(() => window.play([0x90, 0x3c, 0x7f]));
  await page.until((index) => window.streamed[index] === '90 3c 7f\n', interrupted);
  assert.deepEqual(await page.evaluate(() => window.interrupt('receive', 'midi1')), [
    ['receive', 'midi1'],
  ]);
  const stopped = await finished(page, interrupted);
  assert.match(stopped.stdout, /^90 3c 7f\ninterrupted 130$/m, stopped.stderr);
  await page.until(() => window.chips().length === 0);
  assert.equal(await page.evaluate(() => window.inputOpen()), false);
  assert.equal(await page.evaluate(() => window.listening()), false);

  const counted = await started(page, 'midi receive midi1 --count 1; echo "counted $?"');
  await page.until(() => window.listening() && window.chips().length === 1);
  await page.evaluate(() => window.play([0x80, 0x3c, 0x00]));
  const once = await finished(page, counted);
  assert.match(once.stdout, /^80 3c 00\ncounted 0$/m, once.stderr);
  await page.until(() => window.chips().length === 0);
  assert.equal(await page.evaluate(() => window.inputOpen()), false);

  const closing = await started(page, 'midi receive midi1; echo "closed $?"');
  await page.until(() => window.listening() && window.chips().length === 1);
  await page.evaluate(() => window.deep('[data-surface="live"] [data-action="live-act"]').click());
  const closed = await finished(page, closing);
  assert.match(closed.stdout, /closed 1/);
  assert.match(closed.stderr, /midi: midi1 was closed in SLICC/);
  await page.until(() => window.chips().length === 0);

  const switching = await started(page, 'midi receive midi1; echo "switched $?"');
  await page.until(() => window.listening() && window.chips().length === 1);
  await midiSwitch(page, false);
  const switched = await finished(page, switching);
  assert.match(switched.stdout, /switched 1/);
  assert.ok(switched.stderr.includes(OFF), switched.stderr);
  await page.until(() => window.chips().length === 0);
  assert.equal(await page.evaluate(() => window.inputOpen()), false);
  assert.equal(await page.evaluate(() => window.listening()), false);
  assert.deepEqual(page.errors, []);
});

test('a boot on an /etc/group without audio adds it with gid 29 and puts every cone and scoop in it, and a scoop the agent adds joins it too', async (t) => {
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
  assert.ok(scoop.groups.includes(29), JSON.stringify(scoop));
  assert.ok(!scoop.groups.includes(27), JSON.stringify(scoop));
  await page.evaluate(() =>
    globalThis.sliccAgentSource().users.add({ name: 'cone-2', groups: [] })
  );
  await run(
    page,
    "grep -v '^audio:' /etc/group > /tmp/group && cat /tmp/group > /etc/group; grep -c '^audio:' /etc/group; echo \"gone $?\""
  );
  await shows(page, 'gone 1');

  await page.reload();
  await ready(page);
  const audio = await page.evaluate(async () =>
    (await globalThis.sliccAgentSource().groups.list()).find((group) => group.name === 'audio')
  );
  assert.equal(audio?.gid, 29, JSON.stringify(audio));
  assert.deepEqual([...audio.members].sort(), ['cone', 'cone-2', 'scoop-site']);
  const ids = await asCone(page, 'id -nG');
  assert.match(ids.stdout, /\baudio\b/);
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
  assert.match(scoopIds.stdout, /\baudio\b/, scoopIds.stderr);
  assert.doesNotMatch(scoopIds.stdout, /\bsudo\b/);
  await assert.rejects(
    page.evaluate(() => globalThis.sliccAgentSource().groups.addMember('audio', 'scoop-site')),
    /bios refuses the group audio/
  );
  assert.deepEqual(page.errors, []);
});
