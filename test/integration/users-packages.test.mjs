import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AGENT_BUDGET, agentState, boot, ready, run, shows } from './bios.mjs';
import { offered } from './catalog.mjs';
import { chrome, color, narrow, wide } from './users-fixture.mjs';

const RSYNC = '@ai-ecoverse/wasm-rsync';

const row = (page, id) =>
  page.evaluate(
    (id) =>
      document
        .querySelector('slicc-app')
        .model.updates.packages()
        .find((item) => item.id === id),
    id
  );

test('optional packages installed before the upgrade come back for root, in the new global directory', async (t) => {
  const page = await chrome.page(t);
  await boot(page);
  await page.until(() =>
    document
      .querySelector('slicc-app')
      .model.updates.packages()
      .some((item) => item.id === 'rsync')
  );
  const planted = await offered(RSYNC);
  await page.evaluate(async (version) => {
    const put = async (path, text) => {
      let dir = await navigator.storage.getDirectory();
      const names = path.split('/');
      const name = names.pop();
      for (const part of names) dir = await dir.getDirectoryHandle(part, { create: true });
      const writable = await (await dir.getFileHandle(name, { create: true })).createWritable();
      await writable.write(text);
      await writable.close();
    };
    const old = 'home/.local/share/pnpm/global/v11/1-before';
    await put(
      `${old}/package.json`,
      JSON.stringify({ dependencies: { '@ai-ecoverse/wasm-rsync': version } })
    );
    await put(
      `${old}/node_modules/@ai-ecoverse/wasm-rsync/package.json`,
      JSON.stringify({ name: '@ai-ecoverse/wasm-rsync', version })
    );
  }, planted);
  await page.reload();
  await ready(page);
  await page
    .within(AGENT_BUDGET, () =>
      document
        .querySelector('slicc-app')
        .model.updates.packages()
        .some((item) => item.id === 'rsync' && item.state === 'installed')
    )
    .catch(async (error) => {
      throw new Error(
        `${error.message}\nrsync waits for the pnpm store behind the agent's install\n${await agentState(page)}`
      );
    });
  const version = await offered(RSYNC);
  assert.equal((await row(page, 'rsync')).version, version);
  assert.equal((await row(page, 'git')).state, 'available');
  await run(
    page,
    `rsync --version | head -1 | grep -c "version ${version.split('-')[0]}" | sed "s/^/rsync ran /"`
  );
  await shows(page, 'rsync ran 1');

  const show = async () => {
    await page.evaluate(() => document.querySelector('slicc-app').show('updates'));
    await page.until(
      () =>
        !!document
          .querySelector('slicc-app')
          .dock.content('updates')
          ?.shadowRoot?.querySelector('li[data-id="rsync"][data-state="installed"]')
    );
    await page.evaluate(() =>
      document
        .querySelector('slicc-app')
        .dock.content('updates')
        .shadowRoot.querySelector('section[data-section="packages"]')
        .scrollIntoView({ block: 'start' })
    );
    await new Promise((resolve) => setTimeout(resolve, 300));
  };
  await color(page, 'light');
  await show();
  await page.screenshot(new URL('upgraded-packages-light.png', page.dir));
  await page.evaluate(() =>
    document
      .querySelector('slicc-app')
      .dock.content('updates')
      .shadowRoot.querySelector('li[data-id="rsync"]')
      .scrollIntoView({ block: 'center' })
  );
  await page.screenshot(new URL('upgraded-rsync-light.png', page.dir));
  await color(page, 'dark');
  await page.screenshot(new URL('upgraded-rsync-dark.png', page.dir));
  await color(page, 'light');
  await narrow(page, show);
  await page.evaluate(() =>
    document
      .querySelector('slicc-app')
      .dock.content('updates')
      .shadowRoot.querySelector('li[data-id="rsync"]')
      .scrollIntoView({ block: 'center' })
  );
  await page.screenshot(new URL('upgraded-rsync-420.png', page.dir));
  await wide(page);
  assert.deepEqual(page.errors, []);
});
