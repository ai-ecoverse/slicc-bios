import assert from 'node:assert/strict';
import { test } from 'node:test';
import { run, screen, shows } from './bios.mjs';
import { answer, CLICK, pressDeep, seven } from './capture-consent-fixture.mjs';
import { shoot } from './shots.mjs';

async function pressConfirm(page, which) {
  await page.until((which) => {
    const walk = (root) => {
      for (const element of root.querySelectorAll('*')) {
        if (element.localName === 'slicc-confirm') return element;
        const inner = element.shadowRoot && walk(element.shadowRoot);
        if (inner) return inner;
      }
      return null;
    };
    window.confirmed = walk(document);
    return !!window.confirmed?.shadowRoot?.querySelector(`[data-${which}]`);
  }, which);
  const { x, y } = await page.evaluate((which) => {
    const box = window.confirmed.shadowRoot
      .querySelector(`[data-${which}]`)
      .getBoundingClientRect();
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  }, which);
  for (const type of ['mousePressed', 'mouseReleased'])
    await page.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 });
}

const DECIDING = 'waiting for the agent to answer the request to capture';

const count = (text, part) => text.split(part).length - 1;

test('with the agent answering once, a typed screencapture records with no dialog, and a background one shows only the click item, whose action runs the picker inside the click', async (t) => {
  const page = await seven(t);
  await run(page, 'screencapture -x /tmp/typed.png; echo "typed $?"');
  await shows(page, 'typed 0');
  assert.deepEqual(await page.evaluate(() => window.clickItems()), []);
  const [typed] = await page.evaluate(() => window.faux.seen);
  assert.equal(typed.kind, 'capture.screen');
  assert.equal(typed.signal, true);
  assert.match(typed.tag, /"where":"terminal:/);

  await run(page, 'sleep 8; screencapture -x /tmp/background.png; echo "background $?"');
  await page.until(() => window.clickItems().length === 1);
  const [item] = await page.evaluate(() => window.clickItems());
  assert.equal(item.subject, 'capture');
  assert.equal(item.what, 'screen');
  assert.equal(item.here, true);
  assert.equal(item.action, 'Choose what to share');
  assert.equal(item.title, 'Choose what to share?');
  assert.match(
    item.body,
    /A program asks SLICC to capture your screen\. You pick what to share next\./
  );
  assert.ok(item.expiresAt - item.createdAt === 300000);
  await shows(page, "waiting for a click in SLICC's tab: choose what to share");
  assert.equal(await page.evaluate(() => window.displays.length), 1);
  await shoot(page, 'capture-click-item');
  await pressDeep(page, `${CLICK} [data-action="once"]`);
  await shows(page, 'background 0');
  assert.deepEqual(await page.evaluate(() => window.displays), [
    { active: true },
    { active: true },
  ]);
  assert.deepEqual(await page.evaluate(() => window.clickItems()), []);
  assert.equal(await page.evaluate(() => window.prompted), 0);
  assert.deepEqual(page.errors, []);
});

test('a microphone recording asks for a click only while the browser would prompt, and a blocked one fails at once', async (t) => {
  const page = await seven(t);
  const record = (name) =>
    `sleep 8; exec 3<>/dev/embedder; printf '%s\\n' '{"kind":"audio.record","seconds":1}' >&3; cat <&3 > /dev/null; echo "${name} $?"; exec 3<&-`;
  await run(page, record('granted'));
  await shows(page, 'granted 0', 60000);
  assert.deepEqual(await page.evaluate(() => window.clickItems()), []);

  await page.evaluate(() => {
    window.micState = 'prompt';
  });
  await run(page, record('prompt'));
  await page.until(() => window.clickItems().length === 1);
  const [item] = await page.evaluate(() => window.clickItems());
  assert.equal(item.action, 'Allow microphone');
  assert.equal(item.what, 'microphone');
  await pressDeep(page, `${CLICK} [data-action="once"]`);
  await shows(page, 'prompt 0', 60000);
  assert.equal(await page.evaluate(() => window.mics.at(-1).active), true);

  await page.evaluate(() => {
    window.micState = 'denied';
  });
  await run(page, record('denied'));
  await shows(page, 'microphone permission is blocked for this site');
  await shows(page, 'denied 1');
  assert.equal(await page.evaluate(() => window.mics.length), 2);
  assert.equal(await page.evaluate(() => window.prompted), 0);
  assert.deepEqual(page.errors, []);
});

test('a deny with a message reaches the program as EACCES with that message, EAGAIN shows seven’s own prompt, and Cancel on the click item refuses', async (t) => {
  const page = await seven(t);
  await answer(page, { answer: 'deny', message: 'capture: denied by the approval judge: not now' });
  await run(
    page,
    `printf '%s\\n' '{"kind":"capture.screen","type":"image/png"}' | cat > /dev/embedder; echo "denied $?"`
  );
  await shows(page, 'capture: denied by the approval judge: not now');
  await shows(page, 'denied 1');
  assert.equal(await page.evaluate(() => window.displays.length), 0);

  await answer(page, 'EAGAIN');
  await run(page, 'sleep 8; screencapture -x /tmp/fallback.png; echo "fallback $?"');
  await pressConfirm(page, 'cancel');
  await shows(page, 'fallback 1');
  assert.equal(await page.evaluate(() => window.prompted), 1);
  assert.deepEqual(await page.evaluate(() => window.clickItems()), []);

  await answer(page, 'once');
  await run(page, 'sleep 12; screencapture -x /tmp/cancelled.png; echo "cancelled $?"');
  await page.until(() => window.clickItems().length === 1);
  await pressDeep(page, `${CLICK} [data-action="deny"]`);
  await shows(page, 'cancelled 1');
  assert.equal(await page.evaluate(() => window.displays.length), 0);
  assert.deepEqual(await page.evaluate(() => window.clickItems()), []);
  assert.deepEqual(page.errors, []);
});

test('a guest-tainted process reaches the agent with its tags', async (t) => {
  const page = await seven(t);
  await answer(page, { answer: 'deny', message: 'capture: the guest’s seat said no' });
  const result = await page.evaluate(async () => {
    const client = await globalThis.sliccRequestsClient();
    try {
      return await client.run(
        [
          'sh',
          '-c',
          `printf '%s\\n' '{"kind":"capture.screen","type":"image/png"}' | cat > /dev/embedder; echo "guest $?"`,
        ],
        { tag: 'slicc-taint:guest-seat-1' }
      );
    } finally {
      await client.close();
    }
  });
  assert.match(result.stdout, /guest 1/);
  assert.match(result.stderr, /capture: the guest’s seat said no/);
  const [seen] = await page.evaluate(() => window.faux.seen);
  assert.ok([seen.tag, ...seen.tags].includes('slicc-taint:guest-seat-1'), JSON.stringify(seen));
  assert.equal(await page.evaluate(() => window.displays.length), 0);
  assert.deepEqual(page.errors, []);
});

test('an agent that answers once after 3 s shows one waiting line and then the click item as before', async (t) => {
  const page = await seven(t);
  await answer(page, 'slow');
  await run(page, 'sleep 8; screencapture -x /tmp/slow.png; echo "slow $?"');
  await shows(page, DECIDING);
  await page.until(() => window.clickItems().length === 1);
  await shows(page, "waiting for a click in SLICC's tab: choose what to share");
  await pressDeep(page, `${CLICK} [data-action="once"]`);
  await shows(page, 'slow 0');
  assert.equal(count(await screen(page), DECIDING), 1);
  assert.deepEqual(await page.evaluate(() => window.displays), [{ active: true }]);
  assert.deepEqual(await page.evaluate(() => window.clickItems()), []);
  assert.equal(await page.evaluate(() => window.prompted), 0);
  assert.deepEqual(page.errors, []);
});
