import assert from 'node:assert/strict';
import { test } from 'node:test';
import { agentState, agentUp, listsAccount, ready } from './bios.mjs';
import { chrome, helpers, packages, SHOWN, storageStub } from './chat-fixture.mjs';
import {
  adobeSignIn,
  agentTools,
  CONE_MEMORY,
  changesPanel,
  chatsAndRestarts,
  consentRefusals,
  freezerPanel,
  GLOBAL_MEMORY,
  mcpSettings,
  memoryPanel,
  monitorPanel,
  panelCommands,
  panelTabs,
  reloadKeepsStorage,
  secondTabChats,
  signInWindows,
  storageNotice,
} from './chat-steps.mjs';

test('chat in seven answers through the agent worker, Bedrock and the page fetch', {
  timeout: 35 * 60 * 1000,
}, async (t) => {
  const page = await chrome.page(t);
  await page.init(helpers);
  await page.init(storageStub);
  await page.init(signInWindows);
  await page.init(() => {
    globalThis.sliccKernelDebug = true;
  });
  await page.goto('/');
  await ready(page, undefined, { tools: false });
  await page.evaluate(
    (global, cone) =>
      Promise.all([
        window.writeFile(
          global,
          '## About the user\n\n### Name\ntag: user\n\nThe user is Sam, at Example Inc.\n\n## Preferences\n\n### Short replies\ntag: feedback\n\nSam likes short replies with the answer first.\n'
        ),
        window.writeFile(
          cone,
          '## Projects\n\nExample Inc. keeps its forecasts in a small API called harbor.\n\n### harbor releases\ntag: project\n\nharbor ships on Fridays, after the forecast tests pass.\n'
        ),
      ]),
    GLOBAL_MEMORY,
    CONE_MEMORY
  );
  await page.evaluate(() => {
    window.progress = [];
    window.agentRow = () =>
      document
        .querySelector('slicc-app')
        .model.updates.list()
        .find((item) => item.id === 'agent');
    window.updatesButton = (id, action) =>
      document
        .querySelector('slicc-app')
        .dock.content('updates')
        ?.shadowRoot?.querySelector(`article[data-id="${id}"] swc-button[data-action="${action}"]`);
    window.updatesOpen = () =>
      document.querySelector('slicc-app').dock.api.panels.some((panel) => panel.id === 'updates');
    document.querySelector('slicc-app').model.updates.on('items', () => {
      const { progress } = window.agentRow();
      if (progress) window.progress.push(progress);
      const { state } = window.agentRow();
      if (['checking', 'downloading', 'linking'].includes(state))
        window.installStart ??= performance.now();
      if (state === 'installed') window.installEnd ??= performance.now();
    });
  });
  await page
    .within(
      SHOWN,
      (packages) => {
        const { state, progress } = window.agentRow();
        return (
          state === 'downloading' &&
          progress.done > 0 &&
          progress.total === packages &&
          window.updatesOpen() &&
          !document.querySelector('slicc-app').model.updates.ready()
        );
      },
      packages
    )
    .catch(async (error) => {
      throw new Error(
        `the panel never showed the download: ${error.message}\n${await agentState(page)}`
      );
    });
  await page.until(
    () =>
      !!document
        .querySelector('slicc-app')
        .dock.content('updates')
        ?.shadowRoot?.querySelector('article[data-id="agent"] swc-progress-bar[value]')
  );
  await page.screenshot(new URL('installing.png', page.dir));
  await agentUp(page);
  await listsAccount(page, 'amazon-bedrock');
  await page.until(() => !window.updatesOpen());
  assert.deepEqual(
    await page.evaluate(() => {
      const { state, actions } = window.agentRow();
      return [document.querySelector('slicc-app').model.updates.ready(), state, actions];
    }),
    [true, 'installed', []]
  );
  const measured = await page.evaluate(async () => {
    const root = await navigator.storage.getDirectory();
    const modules = await (
      await (await root.getDirectoryHandle('opt')).getDirectoryHandle('agent')
    ).getDirectoryHandle('node_modules');
    let bytes = 0;
    let packages = 0;
    const walk = async (dir, inModules) => {
      for await (const handle of dir.values()) {
        if (handle.kind !== 'directory') {
          bytes += (await handle.getFile()).size;
          continue;
        }
        if (inModules && !handle.name.startsWith('.') && !handle.name.startsWith('@'))
          packages += 1;
        const scope = inModules && handle.name.startsWith('@');
        await walk(handle, handle.name === 'node_modules' || scope);
      }
    };
    await walk(modules, true);
    return { ms: Math.round(window.installEnd - window.installStart), bytes, packages };
  });
  console.log(
    `agent install: ${measured.ms} ms, ${(measured.bytes / 1e6).toFixed(1)} MB in /opt/agent/node_modules, ${measured.packages} packages`
  );
  const phases = await page.evaluate(() => window.progress.map(({ phase }) => phase));
  const firstLink = phases.indexOf('link');
  assert.ok(firstLink > 0, JSON.stringify(phases.slice(-5)));
  assert.ok(phases.slice(0, firstLink).every((phase) => phase === 'download'));
  assert.ok(phases.slice(firstLink).every((phase) => phase === 'link'));
  const account = await page.evaluate(() =>
    document
      .querySelector('slicc-app')
      .model.settings.accounts()
      .find((item) => item.id === 'amazon-bedrock')
  );
  assert.equal(account.status, 'disconnected');
  assert.equal(
    account.needs ?? null,
    null,
    'Bedrock’s listing no longer asks for a CORS-free transport'
  );

  const { connect, sendChat, booted } = await storageNotice({ page });
  const { keyed } = await chatsAndRestarts({ booted, connect, page, sendChat });

  await secondTabChats({ keyed, page });

  await adobeSignIn({ page });

  await monitorPanel({ page });

  const { color } = await memoryPanel({ page });
  await changesPanel({ color, page });

  await freezerPanel({ color, page });

  await reloadKeepsStorage({ page, sendChat });

  await mcpSettings({ color, page });

  const {
    agentRun,
    lightIn,
    openLastTool,
    settled,
    panelShots,
    confirmOf,
    clickItem,
    cancelClick,
  } = await agentTools({ page, sendChat });
  await consentRefusals({ agentRun, cancelClick, clickItem, confirmOf, page });
  for (const [name, flag, expected] of [
    ['sound', '-A', /The agent \S+ asks SLICC to capture your screen and its sound\./],
    [
      'mic',
      '-g',
      /The agent \S+ asks SLICC to capture your screen, and record from your microphone for up to 1 second\./,
    ],
  ]) {
    await t.test(
      `the agent's capture ${name} shows the picker's click item, and Cancel opens nothing`,
      async () => {
        const capturing = agentRun(
          `sleep 12; screencapture -V 1 ${flag} /tmp/agent-${name}.webm; echo "agent ${name} $?"`
        );
        const pick = await clickItem();
        let refusedCapture;
        try {
          assert.equal(pick.action, 'Choose what to share');
          assert.match(pick.body, expected);
        } finally {
          await cancelClick(pick.id);
          refusedCapture = await capturing;
        }
        assert.match(
          refusedCapture.text,
          /screencapture: the request to capture the screen was dismissed/
        );
        assert.match(refusedCapture.text, new RegExp(`agent ${name} 1`));
        assert.deepEqual(await page.evaluate(() => window.displayOpened), []);
        assert.equal(await page.evaluate(() => window.micOpened), 0);
      }
    );
  }

  const { ownTab } = await panelCommands({ agentRun, page, panelShots });
  await panelTabs({ agentRun, lightIn, openLastTool, ownTab, page, panelShots, settled });
});
