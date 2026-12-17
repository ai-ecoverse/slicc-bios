import assert from 'node:assert/strict';
import { test } from 'node:test';
import { boot, run, shows } from './bios.mjs';
import { chrome, fake, logged, override } from './vault-fixture.mjs';

test('a /dev/sealed request made while the vault hasn’t answered yet fails with ENOTCONN once seven stops waiting, not at the kernel’s timeout', async (t) => {
  t.after(() => fake.set({ mute: false }));
  fake.set({ mute: false, locked: false });
  const page = await chrome.page(t);
  await page.init(override(fake.origin));
  await boot(page);
  await page.until(
    () => document.querySelector('slicc-app').model.vault?.availability() === 'ready'
  );
  fake.set({ mute: true });
  await new Promise((resolve) => setTimeout(resolve, 600));
  await page.evaluate(() => {
    const element = document.querySelector('iframe[data-vault=core]');
    element.setAttribute('src', element.getAttribute('src'));
  });
  await page.until(
    () => document.querySelector('slicc-app').model.vault.availability() === 'connecting'
  );
  const started = Date.now();
  await run(
    page,
    `clear; exec 3<>/dev/sealed; printf '{"v":1,"op":"list"}' >&3; cat <&3; echo; R=EARL; echo "$R"Y`
  );
  await shows(page, 'EARLY');
  const elapsed = Date.now() - started;
  const screen = await page.evaluate(() => {
    const { dock } = document.querySelector('slicc-app');
    const id = dock.api.panels
      .map((panel) => panel.id)
      .findLast((id) => id.startsWith('terminal:'));
    return dock.content(id).screen.textContent;
  });
  assert.match(screen, /ENOTCONN/, screen);
  assert.ok(elapsed < 9000, String(elapsed));
  assert.deepEqual(page.errors, []);
});

test('a vault frame that reloads while a /dev/sealed request waits fails it with ENOTCONN at once, and seven never sends it again', async (t) => {
  t.after(() => fake.set({ mute: false, hold: [] }));
  fake.set({ mute: false, locked: false, hold: [] });
  const page = await chrome.page(t);
  await page.init(override(fake.origin));
  await boot(page);
  await page.until(
    () => document.querySelector('slicc-app').model.vault?.availability() === 'ready'
  );
  const reload = () =>
    page.evaluate(() => {
      const element = document.querySelector('iframe[data-vault=core]');
      element.setAttribute('src', element.getAttribute('src'));
    });
  const relayed = () =>
    fake.log.filter((entry) => entry.role === 'page' && entry.op === 'sealed').length;
  fake.set({ hold: ['sealed'] });
  await new Promise((resolve) => setTimeout(resolve, 600));
  const before = relayed();
  await run(
    page,
    `clear; exec 3<>/dev/sealed; printf '{"v":1,"op":"list"}' >&3; cat <&3; echo; R=HEL; echo "$R"D`
  );
  assert.ok(await logged(() => relayed() === before + 1), 'the vault got the request');
  fake.set({ hold: [], mute: true });
  await new Promise((resolve) => setTimeout(resolve, 600));
  const started = Date.now();
  await reload();
  await shows(page, 'HELD', 20000);
  const elapsed = Date.now() - started;
  const text = await page.evaluate(() => {
    const { dock } = document.querySelector('slicc-app');
    const id = dock.api.panels
      .map((panel) => panel.id)
      .findLast((id) => id.startsWith('terminal:'));
    return dock.content(id).screen.textContent;
  });
  assert.match(text, /ENOTCONN/, text);
  assert.match(text, /reconnected before it answered/, text);
  assert.ok(elapsed < 9000, String(elapsed));
  fake.set({ mute: false });
  await new Promise((resolve) => setTimeout(resolve, 600));
  await reload();
  await page.until(
    () => document.querySelector('slicc-app').model.vault.availability() === 'ready'
  );
  await new Promise((resolve) => setTimeout(resolve, 1000));
  assert.equal(relayed(), before + 1);
  assert.deepEqual(page.errors, []);
});

test('/dev/sealed relays to the vault with the kernel stamp', async (t) => {
  const page = await chrome.page(t);
  await page.init(override(fake.origin));
  await boot(page);
  await run(page, 'S=SEALED; test -c /dev/sealed && echo "$S-YES" || echo "$S-NO"');
  await shows(page, 'SEALED-');
  const present = await page.evaluate(() => {
    const { dock } = document.querySelector('slicc-app');
    const id = dock.api.panels
      .map((panel) => panel.id)
      .findLast((id) => id.startsWith('terminal:'));
    return dock.content(id).screen.textContent.includes('SEALED-YES');
  });
  if (!present) {
    t.skip('this kernel has no /dev/sealed yet (slicc-kernel ≥ 1.68.0)');
    return;
  }
  await run(
    page,
    `exec 3<>/dev/sealed; printf '{"v":1,"op":"list"}' >&3; cat <&3; echo; echo RELAYED`
  );
  await shows(page, 'RELAYED');
  await logged(() => fake.log.some((entry) => entry.op === 'sealed'));
  const relayed = fake.log.find((entry) => entry.op === 'sealed');
  assert.deepEqual(relayed, { role: 'page', op: 'sealed', sealed: 'list', stamp: true });
  assert.deepEqual(page.errors, []);
});

test('under users enforce, a cone’s /dev/sealed request reaches the vault with the cone’s stamp, and seven names the sudo group in its hello', async (t) => {
  const page = await chrome.page(t);
  await page.init(override(fake.origin));
  await boot(page);
  assert.ok(
    await logged(() =>
      fake.log.some((entry) => entry.op === 'hello' && Number.isInteger(entry.sudoGid))
    ),
    JSON.stringify(fake.log.filter((entry) => entry.op === 'hello'))
  );
  const { sudoGid } = fake.log.findLast(
    (entry) => entry.op === 'hello' && Number.isInteger(entry.sudoGid)
  );
  await run(
    page,
    `clear; sudo -u cone bash -c 'exec 3<>/dev/sealed; printf "{\\"v\\":1,\\"op\\":\\"list\\"}" >&3; cat <&3'; echo; echo "CO""NE=$(id -u cone)"`
  );
  const uid = Number(
    await page.until(() => {
      const { dock } = document.querySelector('slicc-app');
      const id = dock.api.panels
        .map((panel) => panel.id)
        .findLast((id) => id.startsWith('terminal:'));
      return /CONE=(\d+)/.exec(dock.content(id).screen.textContent)?.[1];
    })
  );
  assert.ok(uid >= 1000, String(uid));
  assert.ok(
    await logged(() => fake.log.some((entry) => entry.role === 'stamp' && entry.uid === uid))
  );
  const stamp = fake.log.find((entry) => entry.role === 'stamp' && entry.uid === uid);
  assert.equal(stamp.users, 'enforce');
  assert.ok(stamp.groups?.includes(sudoGid), JSON.stringify(stamp));
  assert.deepEqual(page.errors, []);
});
