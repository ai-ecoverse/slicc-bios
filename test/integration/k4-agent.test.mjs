import assert from 'node:assert/strict';
import { test } from 'node:test';
import { agentUp, connectAccount, listsAccount, ready } from './bios.mjs';
import { chrome, find, KEY } from './k4-agent-fixture.mjs';

async function click(page, id, decision) {
  await page.until(
    new Function(
      'id',
      'decision',
      `const list = document.querySelector('slicc-app').model.approvals.list();
      if (!list.some((item) => item.id === id)) return true;
      const dialog = (${find})('slicc-approvals')?.shadowRoot?.querySelector('dialog[data-approval="' + id + '"]');
      dialog?.querySelector('[data-action="full-command"][aria-expanded="false"]')?.click();
      dialog?.querySelector('[data-command], [data-summary]')?.scrollIntoView({ block: 'end' });
      dialog?.querySelector('[data-action="' + decision + '"]')?.click();
      return false;`
    ),
    id,
    decision
  );
}

async function shots(page, name) {
  await page.evaluate(() => {
    const { notices } = document.querySelector('slicc-app').model;
    for (const notice of notices.list()) notices.dismiss(notice.id);
  });
  await new Promise((resolve) => setTimeout(resolve, 1000));
  await shade(page, 'light');
  await page.screenshot(new URL(`${name}-light.png`, page.dir));
  await shade(page, 'dark');
  await page.screenshot(new URL(`${name}-dark.png`, page.dir));
  await shade(page, 'light');
  await page.send('Emulation.setDeviceMetricsOverride', {
    width: 420,
    height: 800,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await page.until(() => document.querySelector('slicc-app').screen === 'phone');
  await page.evaluate(() => document.querySelector('slicc-app').show('chat'));
  await new Promise((resolve) => setTimeout(resolve, 800));
  await page.screenshot(new URL(`${name}-420.png`, page.dir));
  await page.send('Emulation.clearDeviceMetricsOverride');
  await page.until(() => document.querySelector('slicc-app').screen === 'desktop');
}

const shade = (page, value) =>
  page.evaluate((value) => {
    const app = document.querySelector('slicc-app');
    if (app.color !== value) app.toggleColor();
  }, value);

test('enforce: a cone agent’s sudo asks the human through the agent’s approvals, naming the agent, Deny refuses it, and Always is refused where bios didn’t offer it', {
  timeout: 35 * 60 * 1000,
}, async (t) => {
  const page = await chrome.page(t);
  await page.goto(`/#${new URLSearchParams({ users: 'enforce' })}`);
  await ready(page, ['slicc:/home# '], { tools: 'first' });
  await agentUp(page);
  await listsAccount(page, 'amazon-bedrock');
  await connectAccount(page, 'amazon-bedrock', KEY);
  await page.evaluate(() => {
    const { notices } = document.querySelector('slicc-app').model;
    for (const notice of notices.list()) notices.dismiss(notice.id);
    const { agent } = document.querySelector('slicc-app').model;
    document.querySelector('slicc-app').show('chat');
    void agent.send(agent.active(), 'List root’s home');
  });
  const [asked] = await page.within(5 * 60 * 1000, () => {
    const list = document.querySelector('slicc-app').model.approvals.list();
    return list.length ? list : null;
  });
  assert.equal(asked.kind, 'sudo');
  assert.equal(asked.command, '/usr/bin/ls -la /root');
  assert.deepEqual([asked.requester.kind, asked.requester.agentId], ['agent', 'cone']);
  assert.equal(asked.target, 'root');
  assert.equal(asked.cwd, '/home/cone');
  await page.until(
    new Function(
      'id',
      `return !!(${find})('slicc-approvals')?.shadowRoot?.querySelector('dialog[data-approval="' + id + '"]')`
    ),
    asked.id
  );
  await new Promise((resolve) => setTimeout(resolve, 1000));
  await shots(page, 'agent-sudo');
  await click(page, asked.id, 'deny');
  await page.within(5 * 60 * 1000, () => {
    const { agent } = document.querySelector('slicc-app').model;
    const id = agent.active();
    return !agent.busy(id) && JSON.stringify(agent.messages(id)).includes('left /root alone');
  });
  const output = await page.evaluate(() => {
    const { agent } = document.querySelector('slicc-app').model;
    return JSON.stringify(agent.messages(agent.active()));
  });
  assert.match(output, /approval denied/);
  assert.match(output, /\bcone\b/);

  await page.evaluate(() => {
    const { agent } = document.querySelector('slicc-app').model;
    void agent.send(agent.active(), 'Change the rules');
  });
  const [rules] = await page.within(5 * 60 * 1000, () => {
    const list = document.querySelector('slicc-app').model.approvals.list();
    return list.length ? list : null;
  });
  assert.equal(rules.command, '/usr/bin/tee /etc/fnox/config.toml');
  assert.equal(rules.always, false);
  const buttons = await page.until(
    new Function(
      'id',
      `const dialog = (${find})('slicc-approvals')?.shadowRoot?.querySelector('dialog[data-approval="' + id + '"]');
      const actions = dialog ? [...dialog.querySelectorAll('[data-action]')].map((b) => b.dataset.action) : [];
      return actions.length ? actions : null;`
    ),
    rules.id
  );
  assert.deepEqual(buttons.sort(), ['deny', 'once', 'stop']);
  await shots(page, 'agent-secret-rules');
  const forced = await page.evaluate(
    (id) =>
      document
        .querySelector('slicc-app')
        .model.approvals.decide(id, 'always')
        .then(
          () => 'decided',
          (error) => error.message
        ),
    rules.id
  );
  assert.match(forced, /Always isn.t offered/);
  await click(page, rules.id, 'deny');
  await page.within(5 * 60 * 1000, () => {
    const { agent } = document.querySelector('slicc-app').model;
    const id = agent.active();
    return !agent.busy(id);
  });
  assert.doesNotMatch(
    await page.evaluate(async () => {
      let dir = await navigator.storage.getDirectory();
      try {
        for (const part of ['etc', 'sudoers.d']) dir = await dir.getDirectoryHandle(part);
        return await (await (await dir.getFileHandle('cone')).getFile()).text();
      } catch {
        return '';
      }
    }),
    /fnox/
  );
  assert.deepEqual(page.errors, []);
});
