import assert from 'node:assert/strict';
import { test } from 'node:test';
import { agentUp, ready } from './bios.mjs';
import { asked, chrome, DEVICE, KIMI } from './k4-agent-fixture.mjs';

test('slicc-agent 6.16+: a Kimi device-code sign-in shows its user code, ends with the token sealed in the vault by the agent’s grant, and no device code or token reaches a URL, the page, its console or the vault log', {
  timeout: 25 * 60 * 1000,
}, async (t) => {
  t.after(() => {
    DEVICE.approved = false;
  });
  const page = await chrome.page(t);
  await page.init('() => { window.open = () => null; }');
  await page.init(() => {
    Object.defineProperty(globalThis, 'sliccExtension', {
      value: Object.freeze({ fetch: (input, init) => fetch(input, init) }),
    });
  });
  await page.goto('/');
  await ready(page, ['slicc:/home# '], { tools: 'first' });
  assert.equal(
    await page.evaluate(() => document.documentElement.dataset.transport),
    'extension',
    'Kimi needs a CORS-free transport, which slicc-extension’s fetch gives seven'
  );
  await agentUp(page);
  await page.within(5 * 60 * 1000, () =>
    (document.querySelector('slicc-app').model.settings.providers?.() ?? []).some(
      (provider) => provider.id === 'kimi-coding' && !provider.blocked
    )
  );
  const before = asked.length;
  const logged = chrome.vault.log.length;
  await page.evaluate(() => {
    window.signedIn = document
      .querySelector('slicc-app')
      .model.settings.connect('kimi-coding')
      .then(
        () => 'ok',
        (error) => error.message
      );
  });
  const prompt = await page.within(5 * 60 * 1000, () => {
    const account = document
      .querySelector('slicc-app')
      .model.settings.accounts()
      .find((item) => item.id === 'kimi-coding');
    return account?.status === 'signing-in' && account.signIn?.code && account.signIn;
  });
  assert.deepEqual(prompt, { url: 'https://auth.kimi.example/device', code: DEVICE.user });
  for (
    let tries = 0;
    tries < 120 && !asked.slice(before).some((item) => item.url === `${KIMI}token`);
    tries += 1
  )
    await new Promise((resolve) => setTimeout(resolve, 500));
  DEVICE.approved = true;
  assert.equal(await page.within(5 * 60 * 1000, () => window.signedIn), 'ok');
  const account = await page.within(60000, () =>
    document
      .querySelector('slicc-app')
      .model.settings.accounts()
      .find((item) => item.id === 'kimi-coding' && item.status === 'connected')
  );
  assert.equal(account.identity, 'Signed in');

  const grants = chrome.vault.log.slice(logged).filter((entry) => entry.op === 'grant-fields');
  assert.equal(grants.length, 1, JSON.stringify(grants));
  assert.equal(grants[0].role, 'agent');
  assert.equal(grants[0].provider, 'kimi-coding');
  const record = chrome.vault.state.records?.find((item) => item.name === grants[0].name);
  assert.equal(record?.value, DEVICE.access);
  assert.equal(record.kind, 'model');
  const listed = await page.evaluate(
    (name) =>
      document
        .querySelector('slicc-app')
        .model.vault.list()
        ?.secrets.find((item) => item.name === name),
    grants[0].name
  );
  assert.match(listed?.placeholder ?? '', /^fnox_proxy_/);

  const calls = asked.slice(before).filter((item) => item.url.startsWith(KIMI));
  assert.ok(
    calls.some((item) => item.url === `${KIMI}token`),
    JSON.stringify(calls)
  );
  const urls = asked.slice(before).map((item) => item.url);
  const page_ = JSON.stringify(
    await page.evaluate(() => ({
      href: location.href,
      accounts: document.querySelector('slicc-app').model.settings.accounts(),
      vault: document.querySelector('slicc-app').model.vault.list(),
      storage: { ...localStorage },
    }))
  );
  for (const secret of [DEVICE.device, DEVICE.access, DEVICE.refresh]) {
    assert.ok(!urls.some((url) => url.includes(secret)), `${secret} reached a URL`);
    assert.ok(!page.console.join('\n').includes(secret), `${secret} reached the console`);
    assert.ok(
      !JSON.stringify(chrome.vault.log).includes(secret),
      `${secret} reached the vault log`
    );
    assert.ok(!page_.includes(secret), `${secret} reached the page`);
  }
  assert.ok(!urls.some((url) => url.includes(DEVICE.user)), 'the user code reached a URL');
  assert.deepEqual(page.errors, []);
});
