import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { agentUp, ready } from './bios.mjs';
import { cliEnv } from './cli.mjs';
import { chrome, cli, hub, slicc } from './inventory-fixture.mjs';

test('slicc agents over the tray from a device without Control is refused, plain and with --watch, and the page itself resets a raw inventory OPEN with EACCES', {
  skip: !cli,
  timeout: 35 * 60 * 1000,
}, async (t) => {
  const page = await chrome.page(t);
  await page.goto('/');
  await ready(page);
  await page.evaluate((url) => localStorage.setItem('slicc-os.tray-hub', url), hub.url);
  await page.reload();
  await ready(page);
  await agentUp(page);
  const joinUrl = await page.within(
    60000,
    () => document.querySelector('slicc-app').model.network.status().links?.joinUrl
  );
  const home = await mkdtemp(join(tmpdir(), 'inventory-home-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const env = { ...cliEnv(), HOME: home, XDG_CONFIG_HOME: join(home, 'config') };
  for (const extra of [[], ['--watch']]) {
    const run = slicc(null, [joinUrl, 'agents', '--json', ...extra], env);
    const timer = setTimeout(() => run.node.kill('SIGKILL'), 120000);
    const code = await run.exited;
    clearTimeout(timer);
    const said = run.stderr.join('');
    assert.equal(code, 3, `${extra}: ${said}\n${run.lines.join('\n')}`);
    assert.match(said, /doesn't allow remote control from this device/);
    assert.equal(
      run.events.some((event) => event.event === 'inventory'),
      false
    );
    assert.equal(said.includes(joinUrl), false);
  }
  const raw = await page.tab();
  await raw.goto('/manifest.json');
  const opened = await raw.evaluate(
    async (join, tray) => {
      localStorage.setItem('slicc-os.tray-hub', tray);
      const { createLeaders } = await import('/seed/leaders.js');
      const { hubClient } = await import('/seed/follow.js');
      const leaders = createLeaders({
        post: hubClient({ origin: null, fetch: (...args) => fetch(...args) }),
        name: 'raw inventory node',
      });
      const out = [];
      for (const meta of [
        { kind: 'agent', op: 'inventory' },
        { kind: 'agent', op: 'inventory', watch: true },
      ]) {
        try {
          const { stream } = await leaders.open(join, meta);
          const read = await Promise.race([
            stream.read(),
            new Promise((resolve) => setTimeout(() => resolve('nothing'), 2000)),
          ]);
          out.push({ opened: true, read: read && read !== 'nothing' ? [...read] : read });
        } catch (error) {
          out.push({ code: error.code, message: error.message });
        }
      }
      return out;
    },
    joinUrl,
    hub.url
  );
  assert.deepEqual(
    opened.map((each) => each.code),
    ['EACCES', 'EACCES'],
    JSON.stringify(opened)
  );
  for (const each of opened) assert.match(each.message, /doesn't allow remote control/);
  await page.evaluate(() => localStorage.removeItem('slicc-os.tray-hub'));
});
