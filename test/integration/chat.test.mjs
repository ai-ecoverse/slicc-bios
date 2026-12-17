import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { atFloor, STARTS_FROM } from '../../src/seed/agent.js';
import { agentState, agentUp, connectAccount, listsAccount, ready, run, shows } from './bios.mjs';
import {
  ADOBE_EXPIRES,
  ADOBE_TOKEN,
  adobeAuth,
  authorized,
  BEDROCK,
  challenges,
  chrome,
  eventually,
  exchanged,
  helpers,
  KEY,
  llm,
  packages,
  SHOWN,
  storageStub,
  toolResults,
  UPDATE,
} from './chat-fixture.mjs';

const signInWindows = () => {
  globalThis.sliccLoginDebug = true;
  window.signInWindows = [];
  const open = window.open;
  window.open = function (...args) {
    if (args[1] === 'slicc-sign-in') window.signInWindows.push(String(args[0]));
    return open.apply(this, args);
  };
};

const GLOBAL_MEMORY = '/root/.pi/agent/memory/MEMORY.md';

const CONE_MEMORY = '/root/.pi/agent/memory/cone/MEMORY.md';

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

  const connect = (key) => connectAccount(page, 'amazon-bedrock', key);
  const sendChat = async (text) => {
    await page.evaluate(() => window.deep(window.chatView().shadowRoot, 'textarea').focus());
    await page.insert(text);
    await page.enter();
  };
  await connect('dummy-wrong-key');
  await page.until(() =>
    document.querySelector('slicc-app').dock.api.panels.some((panel) => panel.id === 'chat:cone')
  );
  await page.evaluate(() => document.querySelector('slicc-app').show('chat'));
  await page.until(
    () => !!window.chatView() && !!window.deep(window.chatView().shadowRoot, 'textarea')
  );
  const booted = await page.evaluate(() => window.persistCalls);
  await sendChat('Say hello');
  await page.until(() => !!window.storageNotice());
  assert.equal(await page.evaluate(() => window.persistCalls), booted + 1);
  const [notice] = await page.evaluate(() =>
    document.querySelector('slicc-app').model.notices.list()
  );
  assert.equal(notice.title, 'SLICC’s files may be cleared');
  assert.match(
    notice.body,
    /^Chrome may clear SLICC’s files and chats when disk space runs low\. (Install SLICC as an app|Bookmark SLICC) to keep them\.$/
  );
  assert.deepEqual(notice.actions.at(-1), { id: 'retry', label: 'Ask again' });
  assert.deepEqual(
    notice.actions.map(({ id }) => id),
    notice.body.includes('Install') ? ['install', 'retry'] : ['retry']
  );
  await page.until(() => !!window.deep(window.chatView().shadowRoot, '.error-card'));
  await page.screenshot(new URL('storage-notice-bookmark-light.png', page.dir));
  await page.evaluate(() => {
    const offer = new Event('beforeinstallprompt', { cancelable: true });
    window.prompted = 0;
    offer.prompt = async () => {
      window.prompted += 1;
    };
    offer.userChoice = Promise.resolve({ outcome: 'dismissed' });
    window.dispatchEvent(offer);
  });
  await page.until(() =>
    document
      .querySelector('slicc-app')
      .model.notices.list()
      .some((notice) => notice.actions[0]?.id === 'install')
  );
  assert.equal(
    (await page.evaluate(() => document.querySelector('slicc-app').model.notices.list()))[0].body,
    'Chrome may clear SLICC’s files and chats when disk space runs low. Install SLICC as an app to keep them.'
  );
  await page.until(() => !!window.deep(window.storageNotice(), '[data-action="install"]'));
  await page.screenshot(new URL('storage-notice-light.png', page.dir));
  await page.evaluate(() => {
    const app = document.querySelector('slicc-app');
    if (app.color !== 'dark') app.toggleColor();
  });
  await page.screenshot(new URL('storage-notice-dark.png', page.dir));
  await page.evaluate(() => document.querySelector('slicc-app').toggleColor());
  await page.send('Emulation.setDeviceMetricsOverride', {
    width: 420,
    height: 800,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await page.until(() => document.querySelector('slicc-app').screen === 'phone');
  await page.evaluate(() => document.querySelector('slicc-app').show('chat'));
  await page.until(() => !!window.chatView() && !!window.storageNotice());
  await page.screenshot(new URL('storage-notice-420.png', page.dir));
  await page.send('Emulation.clearDeviceMetricsOverride');
  await page.until(() => document.querySelector('slicc-app').screen === 'desktop');
  await page.evaluate(() => document.querySelector('slicc-app').show('chat'));
  await page.until(() => !!window.chatView() && !!window.storageNotice());
  await page.evaluate(() => window.deep(window.storageNotice(), '[data-action="install"]').click());
  await page.until(
    () =>
      window.prompted === 1 &&
      document.querySelector('slicc-app').model.notices.list()[0]?.actions.length === 1
  );
  assert.equal(
    await page.evaluate(() =>
      document
        .querySelector('slicc-app')
        .model.notices.act('storage', 'retry')
        .then(
          () => 'kept',
          (error) => error.message
        )
    ),
    'Chrome still doesn’t keep SLICC’s files. Install SLICC as an app or bookmark it, then try again.'
  );
  assert.ok(await page.evaluate(() => !!window.storageNotice()));
  await page.evaluate(() => {
    window.storageAnswers.persist = true;
    window.deep(window.storageNotice(), '[data-action="retry"]').click();
  });
  await page.until(() => !window.storageNotice());
  assert.deepEqual(
    await page.evaluate(() => document.querySelector('slicc-app').model.notices.list()),
    []
  );
  assert.equal(await page.evaluate(() => window.persistCalls), booted + 3);
  assert.match(
    await page.evaluate(() =>
      window.deepText(window.deep(window.chatView().shadowRoot, '.error-card'))
    ),
    /Bedrock rejected the API key\.[\s\S]*security token included in the request is invalid[\s\S]*Open settings/
  );
  await page.screenshot(new URL('error-card.png', page.dir));
  await connect(KEY);
  await page.until(
    () =>
      document
        .querySelector('slicc-app')
        .model.settings.accounts()
        .find((item) => item.id === 'amazon-bedrock').status === 'connected'
  );

  await page.until(() =>
    document.querySelector('slicc-app').dock.api.panels.some((panel) => panel.id === 'chat:cone')
  );
  await page.evaluate(() => document.querySelector('slicc-app').show('chat'));
  await page.until(
    () => !!window.chatView() && !!window.deep(window.chatView().shadowRoot, 'textarea')
  );
  assert.deepEqual(
    await page.evaluate(() =>
      document
        .querySelector('slicc-app')
        .dock.api.panels.map((panel) => panel.id)
        .filter((id) => id === 'chat' || id.startsWith('chat:'))
    ),
    ['chat:cone']
  );
  await page.evaluate(() => window.deep(window.chatView().shadowRoot, 'textarea').focus());
  await page.insert('Say hello');
  await page.enter();
  await page.until(() =>
    window.deepText(window.chatView().shadowRoot).includes('Hello from Bedrock in seven.')
  );
  await page.screenshot(new URL('chat.png', page.dir));

  const keyed = () =>
    llm.requests.filter(
      (request) =>
        request.url.startsWith(BEDROCK) &&
        request.headers.some(
          ([name, value]) => name.toLowerCase() === 'authorization' && value === `Bearer ${KEY}`
        ) &&
        !request.body.includes('Give this chat a title')
    );
  const sent = keyed();
  assert.equal(sent.length, 1);
  assert.match(sent[0].url, /\/model\/us\.anthropic\.claude-sonnet-5-5\/converse-stream$/);
  assert.equal(sent[0].method, 'POST');
  assert.match(sent[0].body, /Say hello/);
  assert.equal(await page.evaluate(() => window.agentRow().state), 'installed');

  const lock = await readFile(
    new URL('../../src/packages/agent/pnpm-lock.yaml', import.meta.url),
    'utf8'
  );
  await page.evaluate(async () => {
    const client = await globalThis.sliccKernelClient();
    window.kernelSaw = [];
    await client.fs.watch(['/var/lib/slicc/agent'], { recursive: true }, ({ paths = [] }) =>
      window.kernelSaw.push(...paths)
    );
  });
  chrome.overrides.set('/packages/agent/pnpm-lock.yaml', `${lock}# updated\n`);
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await page.within(UPDATE, () => window.agentRow().state === 'ready');
  await page
    .within(5000, () =>
      ['applied.json', 'pnpm-lock.yaml'].every((name) =>
        window.kernelSaw.some((path) => path.endsWith(`/var/lib/slicc/agent/${name}`))
      )
    )
    .catch(async (error) => {
      throw new Error(
        `the running kernel never saw seven's own writes under /var/lib/slicc/agent: ${error.message}\nsaw ${JSON.stringify(await page.evaluate(() => window.kernelSaw))}`
      );
    });
  assert.deepEqual(await page.evaluate(() => [window.agentRow().actions, window.updatesOpen()]), [
    ['restart-agent'],
    false,
  ]);
  const restarted = await page.evaluate(async (dist) => {
    const manifest = JSON.parse(await window.readFile(`${dist}/package.json`));
    const owner = await window.readFile(`${dist}/dist/owner.js`);
    const port = await window.readFile(`${dist}/dist/spectrum/agent-port.js`);
    if (!/^(?:class AgentAdapter extends |var AgentAdapter = class extends )/m.test(port))
      throw new Error(
        'agent-port.js declares no AgentAdapter class, neither as `class AgentAdapter extends` nor as `var AgentAdapter = class extends`'
      );
    await window.writeFile(
      `${dist}/dist/owner.js`,
      `${owner}\nglobalThis.sevenAdapters = [...(globalThis.sevenAdapters ?? []), 'next'];\n`
    );
    await window.writeFile(
      `${dist}/dist/spectrum/agent-port.js`,
      `${port}\nAgentAdapter.prototype.sevenBuild = 'next';\n`
    );
    const [major, minor, patch] = manifest.version.split(/[-+]/)[0].split('.').map(Number);
    const next = `${major}.${minor}.${patch + 1}-next`;
    await window.writeFile(`${dist}/package.json`, JSON.stringify({ ...manifest, version: next }));
    return next;
  }, '/opt/agent/node_modules/@ai-ecoverse/slicc-agent');
  assert.equal(
    atFloor(restarted),
    true,
    `the restart fixture's ${restarted} is below ${STARTS_FROM}`
  );
  assert.equal(
    await page.evaluate(() => document.querySelector('slicc-app').model.agent.sevenBuild),
    undefined
  );
  await page.evaluate(() => document.querySelector('slicc-app').show('updates'));
  await page.until(() => !!window.updatesButton('agent', 'restart-agent'));
  await page.screenshot(new URL('restart.png', page.dir));
  await page.evaluate(() => window.updatesButton('agent', 'restart-agent').click());
  await page.until(() => window.agentRow().state === 'current');
  assert.deepEqual(
    await page.evaluate(() => [
      window.agentRow().to,
      globalThis.sevenAdapters,
      document.querySelector('slicc-app').model.agent.sevenBuild,
    ]),
    [restarted, ['next'], 'next']
  );
  await eventually(() => keyed().length === 2, UPDATE);
  assert.match(keyed()[1].body, /channel=\\?"upgrade\\?"/);
  await page.evaluate(() => document.querySelector('slicc-app').show('chat'));
  await page.until(
    () => !!window.chatView() && !!window.deep(window.chatView().shadowRoot, 'textarea')
  );
  await page.until(() => {
    const { agent } = document.querySelector('slicc-app').model;
    return (
      !agent.busy(agent.active()) &&
      window.deepText(window.chatView().shadowRoot).split('Hello from Bedrock in seven.').length ===
        3
    );
  });
  await sendChat('Say hello again');
  assert.equal(await page.evaluate(() => window.persistCalls), booted + 3);
  await page.until(
    () =>
      window.deepText(window.chatView().shadowRoot).split('Hello from Bedrock in seven.').length ===
      4
  );
  assert.equal(keyed().length, 3);

  const other = await page.tab();
  await other.init(helpers);
  await other.goto('/');
  await ready(other);
  await other.until(
    () => document.querySelector('slicc-app').model.tabs?.state().role === 'follower'
  );
  await other.evaluate(() => document.querySelector('slicc-app').show('chat'));
  await other.until(
    () => !!window.chatView() && !!window.deep(window.chatView().shadowRoot, 'textarea')
  );
  await other.until(
    () =>
      window.deepText(window.chatView().shadowRoot).split('Hello from Bedrock in seven.').length ===
      4
  );
  await other.evaluate(() => window.deep(window.chatView().shadowRoot, 'textarea').focus());
  await other.insert('Say hello from the other tab');
  await other.enter();
  const answered = () =>
    window.deepText(window.chatView().shadowRoot).split('Hello from Bedrock in seven.').length ===
    5;
  await other.until(answered);
  await page.until(answered);
  assert.equal(keyed().length, 4);
  assert.match(keyed()[3].body, /Say hello from the other tab/);
  assert.deepEqual(other.errors, []);
  await other.close();

  await page.evaluate(() => document.querySelector('slicc-app').show('settings'));
  await page.evaluate(() => {
    window.adobeStatus = () =>
      document
        .querySelector('slicc-app')
        .model.settings.accounts()
        .find((item) => item.id === 'adobe')?.status;
    window.adobeCancel = () =>
      window.deep(
        document.querySelector('slicc-app').dock.content('settings').shadowRoot,
        '.account[data-id=adobe] [data-action=cancel-sign-in]'
      );
    window.adobeButton = () =>
      window.deep(
        document.querySelector('slicc-app').dock.content('settings').shadowRoot,
        '.account[data-id=adobe] [data-action=connect]'
      );
  });
  const signIn = async () => {
    await page.until(
      () =>
        !!window.adobeButton() &&
        !window.adobeButton().matches('[disabled], [pending], [aria-disabled=true]')
    );
    assert.equal(
      await page.evaluate(() => {
        window.adobeButton().focus();
        return window.adobeButton().matches(':focus-within');
      }),
      true
    );
    await page.press('Enter');
  };
  assert.equal(
    await page.evaluate(() =>
      globalThis
        .sliccLogin('adobe', async () => ({ clientId: 'test-client', scopes: 'openid,AdobeID' }))
        .then(
          () => 'resolved',
          (error) => error.message
        )
    ),
    'signing in to Adobe on this site needs slicc-extension: install slicc-extension, or open SLICC on its sliccy.ai address'
  );
  assert.equal(await page.evaluate(() => window.signInWindows.length), 0);
  assert.equal(authorized.length, 0);
  await page.evaluate(() => localStorage.setItem('slicc-os.sign-in', 'relay'));
  await signIn();
  await page.until(() => window.adobeStatus() === 'signing-in');
  await page.until(() => !!window.adobeCancel());
  assert.equal(
    await page.evaluate(() => document.querySelectorAll('slicc-app > [slot="status"]').length),
    0
  );
  await page.screenshot(new URL('signing-in-light.png', page.dir));
  await page.evaluate(() => {
    const app = document.querySelector('slicc-app');
    if (app.color !== 'dark') app.toggleColor();
  });
  await page.screenshot(new URL('signing-in-dark.png', page.dir));
  await page.evaluate(() => document.querySelector('slicc-app').toggleColor());
  await page.send('Emulation.setDeviceMetricsOverride', {
    width: 420,
    height: 800,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await page.until(() => document.querySelector('slicc-app').screen === 'phone');
  await page.evaluate(() => document.querySelector('slicc-app').show('settings'));
  await page.until(() => !!window.adobeCancel());
  await page.evaluate(() => window.adobeCancel().scrollIntoView({ block: 'center' }));
  await page.screenshot(new URL('signing-in-420.png', page.dir));
  await page.send('Emulation.clearDeviceMetricsOverride');
  await page.until(() => document.querySelector('slicc-app').screen === 'desktop');
  await page.evaluate(() => document.querySelector('slicc-app').show('settings'));
  await page.until(() => !!window.adobeCancel());
  await page.evaluate(() => window.adobeCancel().click());
  await page.until(() => window.adobeStatus() === 'disconnected');
  await eventually(() => authorized.length === 1);
  const quiet = {
    windows: await page.evaluate(() => window.signInWindows.length),
    authorized: authorized.length,
  };
  assert.equal(
    await page.evaluate(() =>
      globalThis
        .sliccLogin('adobe', async () => ({ clientId: 'test-client', scopes: 'openid,AdobeID' }), {
          signal: AbortSignal.abort(),
        })
        .then(
          () => 'resolved',
          (error) => error.name
        )
    ),
    'AbortError'
  );
  assert.deepEqual(
    {
      windows: await page.evaluate(() => window.signInWindows.length),
      authorized: authorized.length,
    },
    quiet
  );
  adobeAuth.hold = false;
  authorized.length = 0;
  await signIn();
  await page.until(
    () =>
      document
        .querySelector('slicc-app')
        .model.settings.accounts()
        .find((item) => item.id === 'adobe')?.status === 'connected'
  );
  const [authorize] = authorized;
  const returned = new URL(authorize.callback_url);
  assert.equal(
    `${returned.origin}${returned.pathname}`,
    `${new URL(chrome.url).origin}/oauth/adobe-callback`
  );
  assert.deepEqual([...returned.searchParams.keys()], ['nonce']);
  assert.match(authorize.code_challenge, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(authorize.code_challenge_method, 'S256');
  assert.equal(authorize.key_label, 'SLICC');
  assert.equal(authorize.state, undefined);
  assert.deepEqual(
    exchanged.map(({ method }) => method),
    ['S256']
  );
  assert.equal(challenges.size, 0);
  await page.until(
    () => document.querySelector('slicc-app').model.tray.status().budget.percent === 42
  );
  assert.deepEqual(
    await page.evaluate(() => {
      const { kind, role, connection, budget } = document
        .querySelector('slicc-app')
        .model.tray.status();
      return { kind, role, connection, percent: budget.percent };
    }),
    { kind: 'hosted', role: 'none', connection: 'offline', percent: 42 }
  );
  await page.until(() =>
    document
      .querySelector('slicc-app')
      .model.settings.models()
      .some((option) => option.id === 'adobe/claude-test')
  );
  await page.screenshot(new URL('adobe.png', page.dir));
  const ims = chrome.vault.state.records.find((record) => record.name === 'ADOBE_IMS_TOKEN');
  assert.deepEqual(
    { kind: ims.kind, provider: ims.provider, source: ims.source },
    { kind: 'model', provider: 'adobe', source: 'oauth:adobe' }
  );
  assert.equal(ims.expiresAt, Date.parse(ADOBE_EXPIRES));

  await page.evaluate(() => {
    const app = document.querySelector('slicc-app');
    window.monitorView = () => app.dock.content('monitor');
    window.monitorSection = (id) =>
      window.monitorView()?.shadowRoot?.querySelector(`.section[data-id="${id}"]`);
    window.monitorRows = (id) => [...(window.monitorSection(id)?.querySelectorAll('.row') ?? [])];
    window.monitorOpen = () => app.dock.api.panels.some((panel) => panel.id === 'monitor');
    window.usageButton = () =>
      window.deep(app.shadowRoot, 'slicc-tray')?.shadowRoot?.querySelector('#usage');
  });
  assert.equal(await page.evaluate(() => window.monitorOpen()), false);
  await page.until(() => window.usageButton()?.localName === 'swc-action-button');
  await page.evaluate(() => window.usageButton().click());
  await page.until(() => window.monitorOpen() && !!window.monitorView()?.shadowRoot);
  const expand = async () => {
    await page.until(() =>
      ['processes'].every(
        (id) => Number(window.monitorSection(id)?.querySelector('.num')?.textContent) > 0
      )
    );
    await page.evaluate(() => {
      window.monitorClicked = 0;
    });
    await page.until(() => {
      if (window.monitorRows('processes').length > 0) return true;
      if (Date.now() - window.monitorClicked < 1000) return false;
      window.monitorClicked = Date.now();
      for (const id of ['tasks', 'processes']) {
        const toggle = window.monitorSection(id)?.querySelector('button.toggle');
        if (toggle?.getAttribute('aria-expanded') === 'false') toggle.click();
      }
      return false;
    });
  };
  await expand();
  const watched = await page.evaluate(() => {
    const { monitor, agent } = document.querySelector('slicc-app').model;
    const snapshot = monitor.snapshot();
    const section = (id) => snapshot.sections.find((item) => item.id === id);
    const cones = agent.list().length;
    return {
      updated: snapshot.updatedAt > 0,
      vitals: snapshot.vitals.map((vital) => vital.id),
      cone: snapshot.vitals.find((vital) => vital.id === 'agents')?.unit === `of ${cones}`,
      shell: section('processes').rows.some((row) => /\bbash\b/.test(row.name)),
      shown: window.monitorRows('processes').map((row) => row.dataset.id),
      bar: window.deepText(window.monitorView().shadowRoot.querySelector('.bar')),
    };
  });
  assert.equal(watched.updated, true);
  assert.ok(watched.vitals.includes('agents') && watched.vitals.includes('processes'));
  assert.equal(watched.cone, true);
  assert.equal(watched.shell, true);
  assert.ok(watched.shown.length > 0);
  assert.match(watched.bar, /Live monitor[\s\S]*Updated \d\d:\d\d:\d\d UTC/);
  await page.screenshot(new URL('monitor-light-1280.png', page.dir));
  await page.evaluate(() => {
    const app = document.querySelector('slicc-app');
    if (app.color !== 'dark') app.toggleColor();
  });
  await page.until(() =>
    document
      .querySelector('slicc-app')
      .shadowRoot.querySelector('.swc-theme')
      .classList.contains('swc-theme--dark')
  );
  await page.screenshot(new URL('monitor-dark-1280.png', page.dir));
  await page.evaluate(() => document.querySelector('slicc-app').toggleColor());
  await page.send('Emulation.setDeviceMetricsOverride', {
    width: 420,
    height: 800,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await page.until(() => document.querySelector('slicc-app').screen === 'phone');
  await page.evaluate(() => document.querySelector('slicc-app').show('monitor'));
  await page.until(() => window.monitorOpen() && !!window.monitorView()?.shadowRoot);
  await expand();
  await page.screenshot(new URL('monitor-light-420.png', page.dir));
  await page.send('Emulation.clearDeviceMetricsOverride');
  await page.until(() => document.querySelector('slicc-app').screen === 'desktop');
  await page.evaluate(() => document.querySelector('slicc-app').dock.close('monitor'));
  await page.until(() => !window.monitorOpen());
  await new Promise((resolve) => setTimeout(resolve, 11000));
  assert.deepEqual(page.errors, []);
  assert.ok(
    !(await page.evaluate(
      (token) => document.documentElement.outerHTML.includes(token),
      ADOBE_TOKEN
    ))
  );

  await page.evaluate(() => document.querySelector('slicc-app').show('memory'));
  await page.until(() =>
    window
      .deepText(window.memoryView()?.shadowRoot ?? document)
      .includes('The user is Sam, at Example Inc.')
  );
  await page.evaluate(() => {
    const root = window.memoryView().shadowRoot;
    [...root.querySelectorAll('.bar swc-action-button')]
      .find((button) => button.textContent.includes('Remember'))
      .click();
  });
  await page.until(() => !!window.memoryView().shadowRoot.querySelector('.editor'));
  await page.evaluate(() => {
    const editor = window.memoryView().shadowRoot.querySelector('.editor');
    const fields = {
      title: 'Meetings',
      section: 'About the user',
      tag: 'user',
      body: 'Sam prefers meetings in the morning.',
    };
    for (const [name, value] of Object.entries(fields))
      editor.querySelector(`[name=${name}]`).value = value;
    [...editor.querySelectorAll('swc-button')]
      .find((button) => button.textContent.trim() === 'Save')
      .click();
  });
  await page.until(
    async (path) => (await window.readFile(path)).includes('### Meetings'),
    GLOBAL_MEMORY
  );
  assert.equal(
    await page.evaluate((path) => window.readFile(path), GLOBAL_MEMORY),
    '## About the user\n\n### Name\ntag: user\n\nThe user is Sam, at Example Inc.\n\n### Meetings\ntag: user\n\nSam prefers meetings in the morning.\n\n## Preferences\n\n### Short replies\ntag: feedback\n\nSam likes short replies with the answer first.\n'
  );
  const scope = (name) =>
    page.evaluate((wanted) => {
      const view = window.memoryView();
      const { id } = view.model.memory.scopes().find((item) => item.name === wanted);
      const picker = view.shadowRoot.querySelector('.tools sp-picker[label=Scope]');
      picker.value = id;
      picker.dispatchEvent(new Event('change'));
    }, name);
  const only = (shown, hidden) =>
    page.until(
      ([wanted, unwanted]) => {
        const text = window.deepText(window.memoryView().shadowRoot);
        return text.includes(wanted) && !text.includes(unwanted);
      },
      [shown, hidden]
    );
  const color = async (value) => {
    await page.evaluate((wanted) => {
      const app = document.querySelector('slicc-app');
      if (app.color !== wanted) app.toggleColor();
    }, value);
    await page.until(
      (wanted) =>
        document
          .querySelector('slicc-app')
          .shadowRoot.querySelector('.swc-theme')
          .classList.contains(`swc-theme--${wanted}`),
      value
    );
  };
  const shots = async (name) => {
    await page.screenshot(new URL(`memory-${name}-light.png`, page.dir));
    await color('dark');
    await page.screenshot(new URL(`memory-${name}-dark.png`, page.dir));
    await color('light');
  };
  const screen = async (value) => {
    await page.until((wanted) => document.querySelector('slicc-app').screen === wanted, value);
    await page.evaluate(() => {
      const app = document.querySelector('slicc-app');
      app.show('chat');
      app.show('memory');
    });
    await page.until(() => !!window.memoryView()?.shadowRoot.querySelector('.tools'));
  };
  await page.until(() =>
    window.deepText(window.memoryView().shadowRoot).includes('Sam prefers meetings in the morning.')
  );
  await color('light');
  await screen('desktop');
  await shots('global');
  await scope('cone');
  await only('harbor ships on Fridays', 'The user is Sam, at Example Inc.');
  await shots('cone');
  await page.send('Emulation.setDeviceMetricsOverride', {
    width: 420,
    height: 800,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await screen('phone');
  await scope('cone');
  await only('harbor ships on Fridays', 'The user is Sam, at Example Inc.');
  await page.screenshot(new URL('memory-cone-420.png', page.dir));
  await scope('global');
  await only('The user is Sam, at Example Inc.', 'harbor ships on Fridays');
  await page.screenshot(new URL('memory-global-420.png', page.dir));
  await page.send('Emulation.clearDeviceMetricsOverride');
  await screen('desktop');
  await scope('global');
  await page.until(() => !!window.memoryRow('Meetings')?.querySelector('.head'));
  await page.evaluate(() => {
    const head = window.memoryRow('Meetings').querySelector('.head');
    if (head.getAttribute('aria-expanded') !== 'true') head.click();
  });
  await page.until(() => !!window.memoryRow('Meetings')?.querySelector('.actions'));
  await page.evaluate(() =>
    [...window.memoryRow('Meetings').querySelectorAll('.actions swc-action-button')]
      .find((button) => button.textContent.includes('Forget'))
      .click()
  );
  await page.until(
    () => !!window.deep(document, 'slicc-confirm')?.shadowRoot?.querySelector('dialog[open]')
  );
  await page.evaluate(() =>
    [...window.deep(document, 'slicc-confirm').shadowRoot.querySelectorAll('swc-button')]
      .find((button) => button.textContent.trim() === 'Forget')
      .click()
  );
  await page.until(
    async (path) => !(await window.readFile(path)).includes('### Meetings'),
    GLOBAL_MEMORY
  );
  assert.equal(
    await page.evaluate((path) => window.readFile(path), GLOBAL_MEMORY),
    '## About the user\n\n### Name\ntag: user\n\nThe user is Sam, at Example Inc.\n\n## Preferences\n\n### Short replies\ntag: feedback\n\nSam likes short replies with the answer first.\n'
  );
  await page.until(
    () => !window.deepText(window.memoryView().shadowRoot).includes('Sam prefers meetings')
  );

  assert.equal(
    await page.evaluate(() =>
      document.querySelector('slicc-app').dock.api.panels.some((panel) => panel.id === 'changes')
    ),
    false
  );
  const openChanges = async () => {
    await page.until(
      () =>
        !!window.deep(document.querySelector('slicc-app').shadowRoot, '[data-surface="changes"]')
    );
    await page.evaluate(() =>
      window
        .deep(document.querySelector('slicc-app').shadowRoot, '[data-surface="changes"]')
        .click()
    );
    await page.until(
      () =>
        !!document
          .querySelector('slicc-app')
          .dock.content('changes')
          ?.shadowRoot?.querySelector('[data-unavailable]')
    );
  };
  await openChanges();
  assert.match(
    await page.evaluate(
      () =>
        document
          .querySelector('slicc-app')
          .dock.content('changes')
          .shadowRoot.querySelector('[data-unavailable]').textContent
    ),
    /git/i
  );
  await page.screenshot(new URL('changes-light.png', page.dir));
  await color('dark');
  await page.screenshot(new URL('changes-dark.png', page.dir));
  await color('light');
  await page.send('Emulation.setDeviceMetricsOverride', {
    width: 420,
    height: 800,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await page.until(() => document.querySelector('slicc-app').screen === 'phone');
  await page.evaluate(() => document.querySelector('slicc-app').show('changes'));
  await page.until(
    () =>
      !!document
        .querySelector('slicc-app')
        .dock.content('changes')
        ?.shadowRoot?.querySelector('[data-unavailable]')
  );
  await page.screenshot(new URL('changes-420.png', page.dir));
  await page.send('Emulation.clearDeviceMetricsOverride');
  await page.until(() => document.querySelector('slicc-app').screen === 'desktop');

  await page.evaluate(() => {
    const app = document.querySelector('slicc-app');
    window.freezerView = () => app.dock.content('freezer');
    window.rows = () => app.model.agent.frozen();
    window.cardButton = (id, action) =>
      window
        .freezerView()
        ?.shadowRoot?.querySelector(`.row[data-id="${id}"] [data-action="${action}"]`);
    window.deleteCone = (id) =>
      window.deep(document, `[data-action="delete-cone"][id="delete-${id}"]`);
    window.confirmDialog = () =>
      window.deep(document, 'slicc-confirm')?.shadowRoot?.querySelector('dialog[open]');
    window.confirmButton = (label) =>
      [...window.deep(document, 'slicc-confirm').shadowRoot.querySelectorAll('swc-button')].find(
        (button) => button.textContent.trim() === label
      );
    app.show('freezer');
  });
  const live = await page.evaluate(() => {
    const app = document.querySelector('slicc-app');
    return app.model.agent.list().find((agent) => agent.id === app.model.agent.active());
  });
  await page.until(
    (id) =>
      !!window.freezerView()?.shadowRoot?.querySelector(`.row[data-id="${id}"][data-live]`) &&
      !!window.cardButton(id, 'open'),
    live.id
  );
  const freezerShots = async (name) => {
    await page.screenshot(new URL(`freezer-${name}-light.png`, page.dir));
    await color('dark');
    await page.screenshot(new URL(`freezer-${name}-dark.png`, page.dir));
    await color('light');
    await page.send('Emulation.setDeviceMetricsOverride', {
      width: 420,
      height: 800,
      deviceScaleFactor: 1,
      mobile: false,
    });
    await page.until(() => document.querySelector('slicc-app').screen === 'phone');
    await page.evaluate(() => document.querySelector('slicc-app').show('freezer'));
    await page.until(() => !!window.freezerView()?.shadowRoot?.querySelector('.list'));
    await page.screenshot(new URL(`freezer-${name}-420.png`, page.dir));
    await page.send('Emulation.clearDeviceMetricsOverride');
    await page.until(() => document.querySelector('slicc-app').screen === 'desktop');
    await page.evaluate(() => document.querySelector('slicc-app').show('freezer'));
  };
  await freezerShots('live');

  const removeCone = async ({ id, name }) => {
    await page.evaluate(() => document.querySelector('slicc-app').show('agents'));
    await page.until((id) => !!window.deleteCone(id), id);
    await page.evaluate((id) => window.deleteCone(id).click(), id);
    await page.until(() => !!window.confirmDialog());
    assert.match(
      await page.evaluate(() => window.deep(document, 'slicc-confirm').heading),
      new RegExp(`^Delete cone ${name}( \\(.+\\))?\\?$`)
    );
    await page.evaluate(() => window.confirmButton('Delete cone').click());
    await page.until(() => !window.confirmDialog());
    await page.evaluate(() => document.querySelector('slicc-app').show('freezer'));
  };
  await page.evaluate(() => {
    window.rowsBefore = window.rows().map((row) => row.id);
  });
  await removeCone(live);
  await page.until(() =>
    window.rows().some((row) => !row.live && row.title && !window.rowsBefore.includes(row.id))
  );
  const frozen = await page.evaluate(() =>
    window.rows().find((row) => !row.live && !window.rowsBefore.includes(row.id))
  );
  assert.equal(frozen.name, live.name);
  assert.ok(frozen.messages >= 2);
  await page.until(
    ([id, title]) =>
      window.freezerView().shadowRoot.querySelector(`.row[data-id="${id}"] .title`)?.textContent ===
        title && !!window.cardButton(id, 'thaw'),
    [frozen.id, frozen.title]
  );
  await freezerShots('frozen');

  await page.evaluate(() => {
    window.before = document
      .querySelector('slicc-app')
      .model.agent.list()
      .map((agent) => agent.id);
  });
  await page.evaluate((id) => window.cardButton(id, 'thaw').click(), frozen.id);
  await page.until(() =>
    document
      .querySelector('slicc-app')
      .model.agent.list()
      .some((agent) => agent.kind === 'cone' && !window.before.includes(agent.id))
  );
  const thawed = await page.evaluate(() =>
    document
      .querySelector('slicc-app')
      .model.agent.list()
      .find((agent) => agent.kind === 'cone' && !window.before.includes(agent.id))
  );
  assert.match(thawed.name, new RegExp(`^${live.name}`));
  const twins = async (name) => {
    await page.evaluate(() => {
      const app = document.querySelector('slicc-app');
      app.show('agents');
      const picker = app.shadowRoot.querySelector('header sp-picker');
      if (picker) picker.open = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 1500));
    await page.screenshot(new URL(`twins-${name}.png`, page.dir));
    await page.evaluate(() => {
      const picker = document
        .querySelector('slicc-app')
        .shadowRoot.querySelector('header sp-picker');
      if (picker) picker.open = false;
    });
  };
  await twins('1280-light');
  await page.send('Emulation.setDeviceMetricsOverride', {
    width: 420,
    height: 800,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await page.until(() => document.querySelector('slicc-app').screen === 'phone');
  await twins('420-light');
  await page.send('Emulation.clearDeviceMetricsOverride');
  await page.until(() => document.querySelector('slicc-app').screen === 'desktop');
  await page.evaluate(() => document.querySelector('slicc-app').show('freezer'));

  await page.evaluate(() => {
    window.rowsBefore = window.rows().map((row) => row.id);
  });
  await removeCone(thawed);
  await page.until(
    (id) =>
      !document
        .querySelector('slicc-app')
        .model.agent.list()
        .some((agent) => agent.id === id),
    thawed.id
  );
  await page.until(() =>
    window.rows().some((row) => !row.live && !window.rowsBefore.includes(row.id))
  );
  const gone = await page.evaluate(() =>
    window.rows().find((row) => !row.live && !window.rowsBefore.includes(row.id))
  );
  assert.equal(gone.name, thawed.name);
  await page.until((id) => !!window.cardButton(id, 'remove'), gone.id);
  await page.evaluate((id) => window.cardButton(id, 'remove').click(), gone.id);
  await page.until(() => !!window.confirmDialog());
  assert.match(
    await page.evaluate(() => window.deep(document, 'slicc-confirm').heading),
    new RegExp(`^Remove ${thawed.name}( \\(.+\\))? from the Freezer\\?$`)
  );
  await page.screenshot(new URL('freezer-remove-light.png', page.dir));
  await color('dark');
  await page.screenshot(new URL('freezer-remove-dark.png', page.dir));
  await color('light');
  await page.evaluate(() => window.confirmButton('Cancel').click());
  await page.until(() => !window.confirmDialog());
  assert.ok(await page.evaluate((id) => window.rows().some((row) => row.id === id), gone.id));
  await page.evaluate((id) => window.cardButton(id, 'remove').click(), gone.id);
  await page.until(() => !!window.confirmDialog());
  await page.evaluate(() => window.confirmButton('Remove').click());
  await page.until((id) => !window.rows().some((row) => row.id === id), gone.id);

  await page.evaluate(() => {
    localStorage.setItem('test.storage', JSON.stringify({ persisted: false, persist: true }));
  });
  await page.reload();
  await ready(page);
  await page.until(() =>
    document
      .querySelector('slicc-app')
      .dock.api.panels.some((panel) => panel.id.startsWith('chat:'))
  );
  await page.evaluate(() => document.querySelector('slicc-app').show('chat'));
  await page.until(
    () => !!window.chatView() && !!window.deep(window.chatView().shadowRoot, 'textarea')
  );
  const reloaded = await page.evaluate(() => window.persistCalls);
  await sendChat('Say hello once more');
  await page.until((before) => window.persistCalls === before + 1, reloaded);
  assert.equal(await page.evaluate(() => !!window.storageNotice()), false);
  assert.deepEqual(
    await page.evaluate(() => document.querySelector('slicc-app').model.notices.list()),
    []
  );

  const servers = {
    mcpServers: {
      docs: {
        url: 'https://docs.example.com/mcp',
        headers: { Authorization: 'Bearer ${DOCS_TOKEN}' },
        description: 'Search the product docs',
      },
      tracker: { url: 'https://tracker.example.com/mcp', description: 'Release issues' },
    },
  };
  await run(
    page,
    `mkdir -p /etc/slicc/agent && echo ${Buffer.from(JSON.stringify(servers)).toString('base64')} | base64 -d > /etc/slicc/agent/mcp.json; echo "mcp $((6 * 7))"`
  );
  await shows(page, 'mcp 42');
  await page.until(() => {
    const servers = document
      .querySelector('slicc-app')
      .model.settings.accounts()
      .filter((item) => item.group === 'mcp');
    return (
      servers.length === 2 && servers.find((item) => item.id === 'mcp:tracker')?.auth === 'oauth'
    );
  });
  const [docs, tracker] = await page.evaluate(() =>
    ['mcp:docs', 'mcp:tracker'].map((id) =>
      document
        .querySelector('slicc-app')
        .model.settings.accounts()
        .find((item) => item.id === id)
    )
  );
  assert.deepEqual([docs.auth, docs.secret, docs.status], ['api-key', 'token', 'disconnected']);
  assert.deepEqual([tracker.auth, tracker.status], ['oauth', 'disconnected']);
  const callback = await page.evaluate(async () => {
    const response = await fetch(new URL('../oauth/mcp-callback?code=x&state=y', location.href));
    let dir = await navigator.storage.getDirectory();
    for (const part of 'opt/agent/node_modules/@ai-ecoverse/slicc-agent/dist/oauth'.split('/'))
      dir = await dir.getDirectoryHandle(part);
    const page = await (await dir.getFileHandle('mcp-callback.html')).getFile();
    return {
      status: response.status,
      type: response.headers.get('content-type'),
      same: (await response.text()) === (await page.text()),
      channel: (await page.text()).includes('slicc-mcp-oauth'),
    };
  });
  assert.deepEqual(callback, {
    status: 200,
    type: 'text/html; charset=utf-8',
    same: true,
    channel: true,
  });
  const mcpRow = async () => {
    await page.evaluate(() => document.querySelector('slicc-app').show('settings'));
    await page.until(
      () =>
        !!window.deep(
          document.querySelector('slicc-app').dock.content('settings').shadowRoot,
          '.accounts[data-group=mcp] [data-id="mcp:tracker"]'
        )
    );
    await page.evaluate(() =>
      window
        .deep(
          document.querySelector('slicc-app').dock.content('settings').shadowRoot,
          '.accounts[data-group=mcp]'
        )
        .scrollIntoView({ block: 'center' })
    );
  };
  await mcpRow();
  await page.screenshot(new URL('settings-mcp-light-1280.png', page.dir));
  await color('dark');
  await page.screenshot(new URL('settings-mcp-dark-1280.png', page.dir));
  await color('light');
  await page.send('Emulation.setDeviceMetricsOverride', {
    width: 420,
    height: 800,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await page.until(() => document.querySelector('slicc-app').screen === 'phone');
  await mcpRow();
  await page.screenshot(new URL('settings-mcp-light-420.png', page.dir));
  await page.send('Emulation.clearDeviceMetricsOverride');
  await page.until(() => document.querySelector('slicc-app').screen === 'desktop');

  await page.evaluate(() => {
    const app = document.querySelector('slicc-app');
    window.panelIds = () => app.dock.api.panels.map((panel) => panel.id);
    window.panelLeft = (id) =>
      app.dock.api.getPanel(id)?.group.element.getBoundingClientRect().left ?? null;
    window.panelSide = (id) => {
      const at = window.panelLeft(id);
      const chat = window.panelLeft(window.panelIds().find((panel) => panel.startsWith('chat:')));
      return at === null || chat === null
        ? null
        : at < chat
          ? 'left'
          : at > chat
            ? 'right'
            : 'center';
    };
  });
  const agentRun = async (command) => {
    const before = toolResults.length;
    await page.evaluate(() => document.querySelector('slicc-app').show('chat'));
    await page.until(
      () => !!window.chatView() && !!window.deep(window.chatView().shadowRoot, 'textarea')
    );
    await sendChat(`RUN: ${command}`);
    await eventually(() => toolResults.length > before, 120000);
    await page.until(() => {
      const { agent } = document.querySelector('slicc-app').model;
      return !agent.busy(agent.active());
    });
    return toolResults[before];
  };
  const lightIn = async (viewed) => {
    await viewed.evaluate(() => {
      const app = document.querySelector('slicc-app');
      if (app.color !== 'light') app.toggleColor();
    });
    await viewed.until(() =>
      document
        .querySelector('slicc-app')
        .shadowRoot.querySelector('.swc-theme')
        .classList.contains('swc-theme--light')
    );
  };
  const openLastTool = async () => {
    await page.evaluate(async () => {
      const found = [];
      const walk = (root) => {
        found.push(...root.querySelectorAll('swc-response-status-step[data-target]'));
        for (const element of root.querySelectorAll('*'))
          if (element.shadowRoot) walk(element.shadowRoot);
      };
      walk(window.chatView().shadowRoot);
      window.deep(window.chatView().shadowRoot, 'textarea').blur();
      const last = found.filter((step) => step.querySelector('.run-toggle')).at(-1);
      const status = last.closest('swc-response-status');
      if (status && !status.open) status.click();
      await new Promise((resolve) => setTimeout(resolve, 300));
      if (!last.hasAttribute('data-open')) last.querySelector('.run-toggle').click();
      await new Promise((resolve) => setTimeout(resolve, 300));
      const detail = last.getRootNode().querySelector(`[id="detail-${last.dataset.target}"]`);
      (detail ?? last).scrollIntoView({ block: 'center' });
    });
    await new Promise((resolve) => setTimeout(resolve, 500));
  };
  const settled = (viewed) =>
    viewed.until(() => {
      const app = document.querySelector('slicc-app');
      if (app.model.notices.list().some((notice) => notice.id === 'storage'))
        app.model.notices.dismiss('storage');
      if (!app.dock.api.panels.some((panel) => panel.id === 'monitor')) return true;
      const processes = app.model.monitor
        .snapshot()
        .vitals.find((vital) => vital.id === 'processes');
      return /^\d+$/.test(processes?.value ?? '');
    });
  const panelShots = async (name, viewed, phone) => {
    await lightIn(viewed);
    await settled(viewed);
    await viewed.screenshot(new URL(`panel-${name}-light-1280.png`, page.dir));
    await viewed.evaluate(() => {
      const app = document.querySelector('slicc-app');
      if (app.color !== 'dark') app.toggleColor();
    });
    await viewed.until(() =>
      document
        .querySelector('slicc-app')
        .shadowRoot.querySelector('.swc-theme')
        .classList.contains('swc-theme--dark')
    );
    await settled(viewed);
    await viewed.screenshot(new URL(`panel-${name}-dark-1280.png`, page.dir));
    await viewed.evaluate(() => document.querySelector('slicc-app').toggleColor());
    await viewed.send('Emulation.setDeviceMetricsOverride', {
      width: 420,
      height: 800,
      deviceScaleFactor: 1,
      mobile: false,
    });
    await viewed.until(() => document.querySelector('slicc-app').screen === 'phone');
    await phone();
    await new Promise((resolve) => setTimeout(resolve, 1000));
    await settled(viewed);
    await viewed.screenshot(new URL(`panel-${name}-light-420.png`, page.dir));
    await viewed.send('Emulation.clearDeviceMetricsOverride');
    await viewed.until(() => document.querySelector('slicc-app').screen === 'desktop');
  };

  const confirmOf = () => {
    const walk = (root) => {
      for (const element of root.querySelectorAll('*')) {
        if (element.localName === 'slicc-confirm') return element;
        const inner = element.shadowRoot && walk(element.shadowRoot);
        if (inner) return inner;
      }
      return null;
    };
    return walk(document);
  };
  const clickItem = async () => {
    await page.until(() =>
      document
        .querySelector('slicc-app')
        .model.approvals.list()
        .some((item) => item.kind === 'click')
    );
    return page.evaluate(() =>
      document
        .querySelector('slicc-app')
        .model.approvals.list()
        .find((item) => item.kind === 'click')
    );
  };
  const approvalDialog = (id) => {
    const dialog = window.deep(document, 'slicc-approvals')?.shadowRoot?.querySelector('dialog');
    return {
      open: !!dialog?.open,
      approval: dialog?.dataset.approval ?? null,
      gone: dialog?.dataset.gone ?? null,
      listed: document
        .querySelector('slicc-app')
        .model.approvals.list()
        .some((item) => item.id === id),
    };
  };
  const dialogUntil = async (id, what, ready) => {
    try {
      await page.until(
        (find, id, ready) =>
          new Function(`return (${ready})`)()(new Function(`return (${find})`)()(id), id),
        approvalDialog.toString(),
        id,
        ready.toString()
      );
    } catch (error) {
      const seen = await page.evaluate(
        (find, id) => new Function(`return (${find})`)()(id),
        approvalDialog.toString(),
        id
      );
      assert.fail(
        `waited for ${what} for ${id}, and saw ${JSON.stringify(seen)}: ${error.message}`
      );
    }
  };
  const cancelClick = async (id) => {
    await dialogUntil(
      id,
      'the approvals dialog to open on the click',
      (seen, id) => seen.open && seen.approval === id && !seen.gone
    );
    await page.evaluate(
      (id) => document.querySelector('slicc-app').model.approvals.decide(id, 'deny'),
      id
    );
    await dialogUntil(
      id,
      'the click to leave the list and its dialog to say it was answered elsewhere',
      (seen, id) => !seen.listed && seen.open && seen.approval === id && !!seen.gone
    );
    await page.evaluate(() =>
      window
        .deep(document, 'slicc-approvals')
        .shadowRoot.querySelector('dialog [data-action="close"]')
        .click()
    );
    await dialogUntil(
      id,
      'the dialog to close',
      (seen, id) => !seen.listed && !(seen.open && seen.approval === id)
    );
  };
  const asking = agentRun(
    `printf '{"kind":"open.url","url":"%s"}\\n' https://example.test/agent | cat > /dev/embedder; echo "agent open $?"`
  );
  await page.until(
    (find) => !!new Function(`return (${find})()`)()?.shadowRoot?.querySelector('[data-cancel]'),
    confirmOf.toString()
  );
  assert.match(
    await page.evaluate(
      (find) => new Function(`return (${find})()`)().shadowRoot.textContent,
      confirmOf.toString()
    ),
    /The agent \S+ asks SLICC to open https:\/\/example\.test\/agent/
  );
  await page.evaluate(
    (find) =>
      new Function(`return (${find})()`)().shadowRoot.querySelector('[data-cancel]').click(),
    confirmOf.toString()
  );
  const cancelledOpen = Date.now();
  const refusedOpen = await asking;
  assert.match(refusedOpen.text, /the request to open the page was dismissed/);
  assert.match(refusedOpen.text, /agent open 1/);
  const { targetInfos: agentTabs } = await chrome.cdp.send('Target.getTargets');
  assert.deepEqual(
    agentTabs.filter(({ url }) => url.startsWith('https://example.test/agent')),
    []
  );

  await page.evaluate(() => {
    window.micOpened = 0;
    Object.defineProperty(MediaDevices.prototype, 'getUserMedia', {
      configurable: true,
      writable: true,
      value: async () => {
        window.micOpened += 1;
        throw new DOMException('denied by the test', 'NotAllowedError');
      },
    });
  });
  await new Promise((resolve) =>
    setTimeout(resolve, Math.max(0, cancelledOpen + 10_500 - Date.now()))
  );
  const recording = agentRun(
    `printf '%s\\n' '{"kind":"audio.record","seconds":1}' | cat > /dev/embedder; echo "agent rec $?"`
  );
  const micClick = await clickItem();
  assert.equal(micClick.action, 'Allow microphone');
  assert.match(
    micClick.body,
    /The agent \S+ asks SLICC to record from your microphone for up to 1 second\./
  );
  assert.equal(
    await page.evaluate((find) => !new Function(`return (${find})()`)(), confirmOf.toString()),
    true
  );
  await cancelClick(micClick.id);
  const refusedMic = await recording;
  assert.match(refusedMic.text, /the request to use the microphone was dismissed/);
  assert.match(refusedMic.text, /agent rec 1/);
  assert.equal(await page.evaluate(() => window.micOpened), 0);

  await page.evaluate(() => {
    window.displayOpened = [];
    Object.defineProperty(MediaDevices.prototype, 'getDisplayMedia', {
      configurable: true,
      value: async (constraints) => {
        window.displayOpened.push(constraints);
        throw new DOMException('denied by the test', 'NotAllowedError');
      },
    });
  });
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
          /user cancelled, permission denied, or the surface is protected/
        );
        assert.match(refusedCapture.text, new RegExp(`agent ${name} 1`));
        assert.deepEqual(await page.evaluate(() => window.displayOpened), []);
        assert.equal(await page.evaluate(() => window.micOpened), 0);
      }
    );
  }

  await run(page, 'echo "tab=$SLICC_TAB"');
  await page.until(() =>
    /tab=[0-9a-f-]{36}/.test(
      document
        .querySelector('slicc-app')
        .dock.content(window.panelIds().findLast((id) => id.startsWith('terminal:'))).screen
        .textContent
    )
  );
  const ownTab = await page.evaluate(
    () =>
      document
        .querySelector('slicc-app')
        .dock.content(window.panelIds().findLast((id) => id.startsWith('terminal:')))
        .screen.textContent.match(/tab=([0-9a-f-]{36})/)[1]
  );

  assert.equal(await page.evaluate(() => window.panelIds().includes('monitor')), false);
  const opened = await agentRun('panel open monitor left');
  assert.equal(opened.status, 'success', opened.text);
  await page.until(
    () => window.panelIds().includes('monitor') && window.panelSide('monitor') === 'left'
  );
  await page.evaluate(() => document.querySelector('slicc-app').show('chat'));
  await page.until(() => window.panelSide('monitor') === 'left');
  await panelShots('open-monitor-left', page, async () => {
    const shown = await agentRun('panel open monitor');
    assert.equal(shown.status, 'success', shown.text);
    await page.until(() => window.panelIds().includes('monitor'));
    await page.evaluate(() => document.querySelector('slicc-app').show('monitor'));
  });
  await page.evaluate(() => document.querySelector('slicc-app').show('chat'));

  const reset = await agentRun('panel reset');
  assert.equal(reset.status, 'success', reset.text);
  await page.until(() => !window.panelIds().includes('monitor'));
  assert.deepEqual(
    await page.evaluate(() => ['agents', 'files'].map((id) => window.panelSide(id))),
    ['left', 'left']
  );
  await panelShots('reset', page, async () => {
    const phoneReset = await agentRun('panel reset');
    assert.equal(phoneReset.status, 'success', phoneReset.text);
    await page.until(() => !window.panelIds().includes('monitor'));
  });
  await page.evaluate(() => document.querySelector('slicc-app').show('chat'));

  const second = await page.tab();
  await second.init(helpers);
  await second.goto('/');
  await ready(second);
  await second.until(
    () => document.querySelector('slicc-app').model.tabs?.state().role === 'follower'
  );
  await second.until(() => !!document.querySelector('slicc-app').model.agent);
  await page.send('Page.bringToFront');

  let listed;
  for (let tries = 0; tries < 20; tries += 1) {
    listed = await agentRun('panel tabs --json');
    if (JSON.parse(listed.text.match(/\[[\s\S]*\]/)?.[0] ?? '[]').length === 2) break;
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  const tabs = JSON.parse(listed.text.match(/\[[\s\S]*\]/)[0]);
  assert.equal(tabs.length, 2, listed.text);
  assert.ok(tabs.some((tab) => tab.tab === ownTab));
  const otherTab = tabs.find((tab) => tab.tab !== ownTab).tab;
  const table = await agentRun('panel tabs');
  assert.ok(table.text.includes(ownTab) && table.text.includes(otherTab), table.text);
  await lightIn(page);
  await settled(page);
  await openLastTool();
  await page.screenshot(new URL('panel-tabs-light-1280.png', page.dir));

  const routed = await agentRun(`panel --tab ${otherTab} open monitor right`);
  assert.equal(routed.status, 'success', routed.text);
  await second.evaluate(() => {
    const app = document.querySelector('slicc-app');
    window.panelIds = () => app.dock.api.panels.map((panel) => panel.id);
  });
  await second.until(() => window.panelIds().includes('monitor'));
  assert.equal(await page.evaluate(() => window.panelIds().includes('monitor')), false);
  await second.send('Page.bringToFront');
  await second.until(() => {
    const { dock } = document.querySelector('slicc-app');
    const at = dock.api.getPanel('monitor').group.element.getBoundingClientRect().left;
    const chat = dock.api.panels.find((panel) => panel.id.startsWith('chat:'));
    return !chat || at > dock.api.getPanel(chat.id).group.element.getBoundingClientRect().left;
  });
  await panelShots('tab-other-monitor-right', second, () =>
    second.evaluate(() => document.querySelector('slicc-app').show('monitor'))
  );
  assert.deepEqual(second.errors, []);
  await second.close();
  await page.send('Page.bringToFront');

  await page.evaluate(() => document.querySelector('slicc-app').dock.close('files'));
  await page.until(() => !window.panelIds().includes('files'));
  const refused = await agentRun('panel open files');
  assert.match(
    refused.text,
    /the user closed files (\d+ s ago|just now); ask before opening it again/
  );
  assert.match(refused.text, /exited with code 5/);
  assert.equal(await page.evaluate(() => window.panelIds().includes('files')), false);
  await lightIn(page);
  await settled(page);
  await openLastTool();
  await page.screenshot(new URL('panel-refused-light-1280.png', page.dir));
  assert.deepEqual(page.errors, []);
});
