import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ready, run, screen, shows } from './bios.mjs';
import { answer, CLICK, pressDeep, recording, seven } from './capture-consent-fixture.mjs';
import { shoot } from './shots.mjs';

test('each switch refuses its kind before the agent is asked, ends a live capture when turned off, survives a reload, and no program can reach it', async (t) => {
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
  await run(page, 'screencapture -V 60 /tmp/cut.webm; echo "cut $?"');
  await page.until(() => window.chips().length === 1 && window.displays.length === 1);
  await recording(page);
  await page.evaluate(() =>
    document.querySelector('slicc-app').model.switches.set('screen', false)
  );
  await shows(page, 'cut 0', 60000);
  await page.until(() => window.chips().length === 0);

  await page.evaluate(() =>
    document.querySelector('slicc-app').model.switches.set('microphone', false)
  );
  const before = await page.evaluate(() => window.faux.seen.length);
  await run(
    page,
    `printf '%s\\n' '{"kind":"capture.screen","type":"image/png"}' | cat > /dev/embedder; echo "screen off $?"`
  );
  await shows(page, "screen capture is off in SLICC's settings");
  await shows(page, 'screen off 1');
  await run(
    page,
    `printf '%s\\n' '{"kind":"audio.record","seconds":1}' | cat > /dev/embedder; echo "mic off $?"`
  );
  await shows(page, "microphone capture is off in SLICC's settings");
  await shows(page, 'mic off 1');
  assert.equal(await page.evaluate(() => window.faux.seen.length), before);
  assert.equal(await page.evaluate(() => window.displays.length), 1);

  await run(
    page,
    'grep -rlsF slicc-os.switches /etc /home /root /tmp /var 2>/dev/null; echo "kernel files checked"'
  );
  await shows(page, 'kernel files checked');
  const screen = await page.evaluate(() => {
    const { dock } = document.querySelector('slicc-app');
    const id = dock.api.panels
      .map((panel) => panel.id)
      .findLast((id) => id.startsWith('terminal:'));
    return dock.content(id).screen.textContent;
  });
  assert.doesNotMatch(screen.replace(/grep -rlsF slicc-os\.switches/, ''), /slicc-os\.switches/);

  await page.reload();
  await ready(page);
  assert.deepEqual(
    await page.evaluate(() =>
      document
        .querySelector('slicc-app')
        .model.switches.list()
        .map(({ key, on }) => [key, on])
    ),
    [
      ['camera', true],
      ['microphone', false],
      ['screen', false],
      ['remote-browser', true],
      ['serial', true],
      ['usb', true],
      ['hid', true],
      ['ble', true],
      ['midi', true],
      ['previews', true],
    ]
  );
  await page.evaluate(() => document.querySelector('slicc-app').show('settings'));
  await page.until(() => !!window.deep('[data-surface="switches"] [data-id="screen"]'));
  assert.equal(
    await page.evaluate(() => window.deep('[data-surface="switches"] [data-id="screen"]').checked),
    false
  );
  assert.deepEqual(
    await page.evaluate(() =>
      [...window.deep('[data-surface="switches"]').querySelectorAll('[data-id]')].map((item) => [
        item.dataset.id,
        item.textContent.trim(),
        item.checked,
      ])
    ),
    [
      ['camera', 'Camera', true],
      ['microphone', 'Microphone', false],
      ['screen', 'Screen', false],
      ['remote-browser', 'Browser control from linked devices', true],
      ['serial', 'Serial ports', true],
      ['usb', 'USB devices', true],
      ['hid', 'HID devices', true],
      ['ble', 'Bluetooth devices', true],
      ['midi', 'MIDI devices', true],
      ['previews', 'Public previews', true],
    ]
  );
  await shoot(page, 'capture-switches', { show: 'settings', target: '[data-section="switches"]' });
  await run(page, 'screencapture -x /tmp/still-off.png; echo "still off $?"');
  await shows(page, "screencapture: screen capture is off in SLICC's settings");
  await shows(page, 'still off 1');
  assert.deepEqual(page.errors, []);
});

test('when the page can’t save the Screen switch, turning it off mid-recording still ends the take, its chip goes at once without ending, and the next capture.screen in the page is refused before the agent or the picker', async (t) => {
  const page = await seven(t);
  await page.evaluate(() => {
    window.sawEnded = false;
    document.querySelector('slicc-app').model.live.on('items', (list) => {
      if (list.some((item) => item.endedAt !== undefined)) window.sawEnded = true;
    });
  });
  const saved = await page.evaluate(() => localStorage.getItem('slicc-os.switches'));
  await run(page, 'screencapture -V 60 /tmp/unsaved.webm; echo "unsaved $?"');
  await page.until(() => window.chips().length === 1 && window.displays.length === 1);
  await recording(page);
  const cut = await page.evaluate(() => {
    const { model } = document.querySelector('slicc-app');
    const setItem = Storage.prototype.setItem;
    const refused = [];
    Storage.prototype.setItem = function (key, value) {
      if (this === localStorage && key === 'slicc-os.switches') {
        refused.push(JSON.parse(value));
        throw new DOMException('The quota has been exceeded.', 'QuotaExceededError');
      }
      return setItem.call(this, key, value);
    };
    try {
      model.switches.set('screen', false);
    } finally {
      Storage.prototype.setItem = setItem;
    }
    return {
      refused,
      saved: localStorage.getItem('slicc-os.switches'),
      screen: model.switches.list().find(({ key }) => key === 'screen')?.on,
      items: model.live.items().length,
    };
  });
  assert.deepEqual(cut, { refused: [{ screen: false }], saved, screen: false, items: 0 });
  await shows(page, 'unsaved 0', 60000);
  assert.deepEqual(
    await page.evaluate(() => ({
      recorder: window.take().recorder,
      track: window.displayTrack.readyState,
    })),
    { recorder: 'inactive', track: 'ended' }
  );
  await page.until(() => window.chips().length === 0);
  assert.equal(await page.evaluate(() => window.sawEnded), false);

  const off = "screen capture is off in SLICC's settings";
  assert.equal((await screen(page)).includes(off), false);
  const opened = () => ({
    asked: window.faux.seen.length,
    displays: window.displays.length,
    mics: window.mics.length,
    recorders: window.recorders.length,
  });
  const before = await page.evaluate(opened);
  assert.deepEqual(before, { asked: 1, displays: 1, mics: 0, recorders: 1 });
  await run(
    page,
    `printf '%s\\n' '{"kind":"capture.screen","type":"image/png"}' | cat > /dev/embedder; echo "after $?"`
  );
  await shows(page, off);
  await shows(page, 'after 1');
  assert.deepEqual(await page.evaluate(opened), before);
  assert.deepEqual(await page.evaluate(() => window.clickItems()), []);
  assert.deepEqual(await page.evaluate(() => window.chips()), []);
  assert.equal(await page.evaluate(() => window.prompted), 0);
  assert.deepEqual(page.errors, []);
});

test('the Microphone switch also covers a transcribe that listens: it shows a chip, turning the switch off ends it, and then it is refused while probes still answer', async (t) => {
  const page = await seven(t);
  const listen = (name) =>
    `exec 3<>/dev/embedder; printf '%s\\n' '{"kind":"audio.transcribe","engine":"webspeech","seconds":60}' >&3; cat <&3; echo "${name} $?"; exec 3<&-`;
  await run(page, listen('listening'));
  await page.until(() => window.chips().some((chip) => chip.startsWith('Recording microphone')));
  await page.until(() => window.recognitions === 1);
  assert.deepEqual(await page.evaluate(() => window.faux.seen), []);
  await page.evaluate(() =>
    document.querySelector('slicc-app').model.switches.set('microphone', false)
  );
  await shows(page, 'listening 0', 60000);
  await page.until(() => window.chips().length === 0);

  await run(page, listen('refused'));
  await shows(page, "microphone capture is off in SLICC's settings");
  await shows(page, 'refused 1');
  assert.equal(await page.evaluate(() => window.recognitions), 1);
  await run(
    page,
    `exec 3<>/dev/embedder; printf '%s\\n' '{"kind":"audio.transcribe","status":true}' >&3; cat <&3; echo "probe $?"; exec 3<&-`
  );
  await shows(page, 'platform: ready (Web Speech)');
  await shows(page, 'probe 0');
  assert.equal(await page.evaluate(() => window.prompted), 0);
  assert.deepEqual(page.errors, []);
});

test('turning Screen off while a click item waits withdraws it at once and refuses the request with no click, and its old answer opens nothing, before or after Screen is back on', async (t) => {
  const page = await seven(t);
  const ask = (echo) =>
    run(
      page,
      `sleep 8; printf '%s\\n' '{"kind":"capture.screen","type":"image/png"}' | cat > /dev/embedder; echo "${echo} $?"`
    );
  const decide = (id) =>
    page.evaluate(
      (id) => document.querySelector('slicc-app').model.approvals.decide(id, 'once'),
      id
    );
  await ask('waited');
  await page.until(() => window.clickItems().length === 1);
  await page.until((selector) => !!window.deep(selector), CLICK);
  const [{ id }] = await page.evaluate(() => window.clickItems());
  await page.evaluate(() =>
    document.querySelector('slicc-app').model.switches.set('screen', false)
  );
  await shows(page, "screen capture is off in SLICC's settings");
  await shows(page, 'waited 1');
  await page.until(() => window.clickItems().length === 0);
  await page.until((selector) => !window.deep(selector), CLICK);
  await decide(id);
  await page.evaluate(() => document.querySelector('slicc-app').model.switches.set('screen', true));
  await decide(id);
  assert.deepEqual(await page.evaluate(() => window.clickItems()), []);
  assert.equal(await page.evaluate(() => window.displays.length), 0);

  await ask('again');
  await page.until(() => window.clickItems().length === 1);
  const [next] = await page.evaluate(() => window.clickItems());
  assert.notEqual(next.id, id);
  await decide(id);
  assert.deepEqual(
    (await page.evaluate(() => window.clickItems())).map((item) => item.id),
    [next.id]
  );
  assert.equal(await page.evaluate(() => window.displays.length), 0);
  await pressDeep(page, `${CLICK} [data-action="deny"]`);
  await shows(page, 'again 1');
  assert.equal(await page.evaluate(() => window.displays.length), 0);
  assert.equal(await page.evaluate(() => window.prompted), 0);
  assert.deepEqual(page.errors, []);
});

test('turning Screen off while the agent decides refuses the request at once with the switch-off text, aborts the signal seven handed the agent with it, and the agent’s late once opens nothing', async (t) => {
  const page = await seven(t);
  await answer(page, 'hold');
  await run(
    page,
    `printf '%s\\n' '{"kind":"capture.screen","type":"image/png"}' | cat > /dev/embedder; echo "retired $?"`
  );
  await page.until(() => window.faux.held.length === 1);
  assert.deepEqual(await page.evaluate(() => window.faux.aborted), []);
  await page.evaluate(() =>
    document.querySelector('slicc-app').model.switches.set('screen', false)
  );
  await shows(page, "screen capture is off in SLICC's settings");
  await shows(page, 'retired 1');
  assert.deepEqual(await page.evaluate(() => window.faux.aborted), [
    "screen capture is off in SLICC's settings",
  ]);
  await page.evaluate(() => {
    for (const resolve of window.faux.held) resolve('once');
  });
  await page.evaluate(() => document.querySelector('slicc-app').model.switches.set('screen', true));
  await answer(page, { answer: 'deny', message: 'capture: after the retired wait' });
  await run(
    page,
    `printf '%s\\n' '{"kind":"capture.screen","type":"image/png"}' | cat > /dev/embedder; echo "next $?"`
  );
  await shows(page, 'capture: after the retired wait');
  await shows(page, 'next 1');
  assert.equal(await page.evaluate(() => window.faux.seen.length), 2);
  assert.equal(await page.evaluate(() => window.displays.length), 0);
  assert.deepEqual(await page.evaluate(() => window.clickItems()), []);
  assert.deepEqual(await page.evaluate(() => window.chips()), []);
  assert.equal(await page.evaluate(() => window.prompted), 0);
  assert.deepEqual(page.errors, []);
});
