import assert from 'node:assert/strict';
import { test } from 'node:test';
import { boot, vaultReady } from './bios.mjs';
import { startFakeVault } from './fake-vault.mjs';
import { shoot } from './shots.mjs';
import { chrome, fake, logged, override } from './vault-fixture.mjs';

const roles = (op) => fake.log.filter((entry) => entry.op === op).map((entry) => entry.role);

test('seven embeds the vault at its origin: the page hello, status and list, a locked vault still lists, and changed re-lists', async (t) => {
  const page = await chrome.page(t);
  await page.init(override(fake.origin));
  await boot(page);
  await page.until(() => {
    const vault = document.querySelector('slicc-app').model.vault;
    return vault?.availability() === 'locked' && vault.list()?.secrets.length === 2;
  });
  const frame = await page.evaluate(() => {
    const element = document.querySelector('iframe[data-vault=core]');
    return { src: element.src, hidden: element.hidden };
  });
  assert.deepEqual(frame, { src: `${fake.origin}/`, hidden: true });
  await logged(() => fake.log.some((entry) => entry.op === 'hello'));
  const hello = fake.log.find((entry) => entry.op === 'hello' && entry.role === 'page');
  assert.deepEqual(hello, {
    role: 'page',
    op: 'hello',
    origin: new URL(chrome.url).origin,
    sudoGid: null,
  });
  assert.equal(roles('hello').includes('agent'), false);
  assert.deepEqual(
    await page.evaluate(() =>
      document
        .querySelector('slicc-app')
        .model.vault.list()
        .secrets.map((secret) => secret.name)
    ),
    ['HARBOR_API_KEY', 'TIDE_STATION_TOKEN']
  );
  const refused = await page.evaluate(() =>
    document
      .querySelector('slicc-app')
      .model.vault.put('DOCK_TOKEN', 'dock-value-12345678')
      .then(
        () => null,
        (error) => ({ code: error.code, message: error.message })
      )
  );
  assert.deepEqual(refused, {
    code: 'EACCES',
    message: 'vault is locked: unlock it in the vault window',
  });
  fake.set({ locked: false });
  const hellos = roles('hello').filter((role) => role === 'page').length;
  await page.evaluate(() => {
    const element = document.querySelector('iframe[data-vault=core]');
    element.setAttribute('src', element.getAttribute('src'));
  });
  await page.until(
    () => document.querySelector('slicc-app').model.vault.availability() === 'ready'
  );
  assert.ok(await logged(() => roles('hello').filter((role) => role === 'page').length > hellos));
  const lists = roles('list').length;
  const sealed = await page.evaluate(() =>
    document.querySelector('slicc-app').model.vault.put('DOCK_TOKEN', 'dock-value-12345678')
  );
  assert.equal(sealed.name, 'DOCK_TOKEN');
  await page.until(
    () => document.querySelector('slicc-app').model.vault.list()?.secrets.length === 3
  );
  assert.ok(await logged(() => roles('list').length > lists));
  assert.equal(JSON.stringify(fake.log).includes('dock-value-12345678'), false);
  assert.deepEqual(page.errors, []);
});

test('vault connection diagnostics distinguish a loaded silent frame from a welcome after reload without record values, and the tests’ vault wait names them without the origin', async (t) => {
  const quiet = await startFakeVault({ locked: true, mute: true });
  t.after(() => quiet.close());
  const page = await chrome.page(t);
  await page.init(override(quiet.origin));
  await boot(page, undefined, { tools: false });
  await page.until(
    () => document.querySelector('slicc-app')?.model?.vault?.availability() === 'waiting'
  );
  const before = await page.evaluate(() =>
    document.querySelector('slicc-app').model.vault.diagnostics()
  );
  assert.equal(before.welcomed, false);
  assert.equal(before.locked, null);
  assert.equal(before.statusNull, true);
  assert.deepEqual(before.capabilityKeys, []);
  assert.equal(before.version, null);
  assert.equal(before.loads, 1);
  assert.equal(before.welcomedAt, null);
  assert.ok(before.loadedAt >= before.createdAt);
  assert.ok(before.helloAt >= before.loadedAt);
  const silent = await vaultReady(page, { ms: 1000 }).then(
    () => null,
    (error) => error
  );
  assert.match(
    silent?.message ?? '',
    /^vault after \d+ s: not ready within 1 s: availability waiting; 1 core frame, 1 load; page port \d+ s old: loaded at \d+ s, hello at \d+ s, welcome never; not welcomed; no status$/
  );
  assert.match(silent.cause.message, /^Timed out after 1000 ms/);
  assert.equal(silent.message.includes(new URL(quiet.origin).host), false);
  quiet.set({ mute: false });
  await page.evaluate(() => {
    const frame = document.querySelector('iframe[data-vault=core]');
    frame.setAttribute('src', frame.getAttribute('src'));
  });
  await page.until(
    () => document.querySelector('slicc-app').model.vault.availability() === 'locked'
  );
  const after = await page.evaluate(() =>
    document.querySelector('slicc-app').model.vault.diagnostics()
  );
  assert.equal(after.welcomed, true);
  assert.equal(after.locked, true);
  assert.equal(after.statusNull, false);
  assert.deepEqual(after.capabilityKeys, ['forward']);
  assert.equal(after.version, '1.20.0');
  assert.equal(after.loads, 2);
  assert.equal(after.createdAt, before.createdAt);
  assert.ok(after.loadedAt > before.loadedAt);
  assert.ok(after.helloAt >= after.loadedAt);
  assert.ok(after.welcomedAt >= after.helloAt);
  const locked = await vaultReady(page, { ms: 1000 }).then(
    () => null,
    (error) => error
  );
  assert.match(
    locked?.message ?? '',
    /^vault after \d+ s: not ready within 1 s: availability locked; 1 core frame, 2 loads; page port \d+ s old: loaded at \d+ s, hello at \d+ s, welcome at \d+ s; welcomed; status locked true, version 1\.20\.0, capabilities forward$/
  );
  assert.equal(locked.message.includes(new URL(quiet.origin).host), false);
  assert.deepEqual(Object.keys(after).sort(), [
    'capabilityKeys',
    'createdAt',
    'helloAt',
    'loadedAt',
    'loads',
    'locked',
    'statusNull',
    'version',
    'welcomed',
    'welcomedAt',
  ]);
});

test('the vault button is the vault’s own button.html, themed with seven’s colour scheme', async (t) => {
  const page = await chrome.page(t);
  await page.init(override(fake.origin));
  await boot(page);
  await page.evaluate(() => {
    const host = document.createElement('slicc-vault-button');
    host.id = 'probe';
    host.vault = document.querySelector('slicc-app').model.vault;
    host.config = { intent: { kind: 'unlock' } };
    document.body.append(host);
  });
  const themes = () =>
    fake.log
      .filter((entry) => entry.role === 'button' && entry.op === 'button')
      .map((entry) => entry.theme);
  await page.until(
    () =>
      document
        .querySelector('#probe')
        .shadowRoot.querySelector('iframe')
        ?.style.width.endsWith('px') &&
      document.querySelector('#probe').shadowRoot.querySelector('iframe').style.width !== '0px'
  );
  const frame = await page.evaluate(() => {
    const element = document.querySelector('#probe').shadowRoot.querySelector('iframe');
    return { src: element.src, sandboxed: element.hasAttribute('sandbox') };
  });
  assert.deepEqual(frame, { src: `${fake.origin}/button.html`, sandboxed: false });
  const scheme = () =>
    page.evaluate(() => {
      const element = document.querySelector('#probe').shadowRoot.querySelector('iframe');
      return {
        frame: getComputedStyle(element).colorScheme,
        app: document.querySelector('slicc-app').color,
      };
    });
  assert.ok(await logged(() => themes().length > 0));
  const first = themes().at(-1);
  assert.deepEqual(await scheme(), { frame: first, app: first });
  await page.evaluate(() => document.querySelector('slicc-app').toggleColor());
  assert.ok(await logged(() => themes().at(-1) !== first));
  const second = themes().at(-1);
  assert.deepEqual(await scheme(), { frame: second, app: second });
  await page.evaluate(() => {
    const element = document.querySelector('#probe').shadowRoot.querySelector('iframe');
    element.setAttribute('src', element.getAttribute('src'));
  });
  const count = themes().length;
  assert.ok(await logged(() => themes().length > count));
  assert.equal(themes().at(-1), second);
  assert.ok(['light', 'dark'].includes(first));
  assert.deepEqual(page.errors, []);
});

test('locked, every Secrets action either waits for the unlock with a reason or works, and none fails with an error', async (t) => {
  fake.set({ locked: true, secrets: ['HARBOR_API_KEY', 'TIDE_STATION_TOKEN'], version: 2 });
  const page = await chrome.page(t);
  await page.init(override(fake.origin));
  await boot(page);
  await page.evaluate(() => {
    const deep = (root, selector) => {
      const found = root.querySelector(selector);
      if (found) return found;
      for (const element of root.querySelectorAll('*')) {
        const inner = element.shadowRoot && deep(element.shadowRoot, selector);
        if (inner) return inner;
      }
      return null;
    };
    window.secrets = () => deep(document, 'slicc-secrets');
    window.confirmDialog = () => deep(document, 'slicc-confirm');
    window.within = (selector) => window.secrets()?.shadowRoot.querySelector(selector);
    window.state = (selector) => {
      const form = window.within('[data-form]');
      const submit = form?.querySelector(
        '[data-action=save], [data-action=read], [data-action=download]'
      );
      return {
        form: form?.dataset.form ?? null,
        submitDisabled: submit ? submit.hasAttribute('disabled') : null,
        reason: form?.querySelector('[data-locked]')?.textContent.trim() ?? null,
        entry: form ? form.hasAttribute('data-entry') : null,
        error:
          window.secrets().shadowRoot.querySelector('[role=alert], .error')?.textContent.trim() ??
          null,
        enabled: selector ? !window.within(selector)?.hasAttribute('disabled') : null,
      };
    };
    document.querySelector('slicc-app').show('settings');
  });
  await page.until(
    () => window.secrets()?.shadowRoot.querySelector('section')?.dataset.vault === 'locked'
  );
  const table = {};
  const loggedBefore = fake.log.length;
  const open = async (label, selector) => {
    await page.evaluate(() => window.within('[data-action=cancel]')?.click());
    const before = await page.evaluate((selector) => window.state(selector), selector);
    await page.evaluate((selector) => window.within(selector).click(), selector);
    await page.until(() => !!window.within('[data-form]'));
    await page.evaluate(() => {
      for (const input of window
        .within('[data-form]')
        .querySelectorAll('input[type=password], input[type=text]')) {
        input.value = input.dataset.field === 'name' ? 'DOCK_TOKEN' : 'dock-value-12345678';
        input.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
      }
      window
        .within('[data-form] input')
        ?.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, composed: true })
        );
    });
    await new Promise((resolve) => setTimeout(resolve, 300));
    table[label] = {
      button: before.enabled ? 'enabled' : 'disabled',
      ...(await page.evaluate(() => window.state())),
    };
    delete table[label].enabled;
  };
  await open('Add secret', '[data-action=add-secret]');
  await open('Import…', '[data-tools] [data-action=import]');
  await open('Export…', '[data-tools] [data-action=export]');
  await open('Export backup', '[data-backup] [data-action=export]');
  await open('Replace value', '[data-action=replace]');
  for (const [label, row] of Object.entries(table)) {
    assert.equal(row.error, null, label);
    if (label === 'Add secret' || label === 'Replace value') {
      assert.equal(row.entry, true, label);
      continue;
    }
    assert.equal(row.submitDisabled, true, label);
    assert.equal(row.reason, 'Unlock the vault first', label);
  }
  assert.deepEqual(
    fake.log
      .slice(loggedBefore)
      .filter((entry) => entry.op === 'enter-fields')
      .map((entry) => entry.name),
    ['DOCK_TOKEN', 'HARBOR_API_KEY']
  );
  await page.evaluate(() => window.within('[data-action=cancel]')?.click());
  await page.evaluate(() => window.within('[data-action=remove]').click());
  await page.until(() => !!window.confirmDialog()?.shadowRoot?.querySelector('[data-action]'));
  await page.evaluate(() =>
    window.confirmDialog().shadowRoot.querySelector('[data-action]').click()
  );
  await page.until(
    () => document.querySelector('slicc-app').model.vault.list()?.secrets.length === 1
  );
  table.Remove = {
    button: 'enabled',
    form: null,
    works: 'removed while locked',
    error: await page.evaluate(() => window.state().error),
  };
  assert.equal(table.Remove.error, null);
  t.diagnostic(JSON.stringify(table));
  const framesBefore = fake.log.length;
  await page.evaluate(() => window.within('[data-action=add-secret]').click());
  await page.evaluate(() => {
    const input = window.within('[data-form=add] input[data-field=name]');
    input.value = 'DOCK_TOKEN';
    input.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
    window.within('[data-form=add] [data-action=enter-value]').click();
  });
  await page.until(() => !!window.within('[data-form=add][data-entry] slicc-vault-value'));
  const entered = await logged(() =>
    fake.log
      .slice(framesBefore)
      .findLast(
        (entry) =>
          entry.role === 'value' && entry.op === 'value' && entry.request?.startsWith('enter-')
      )
  );
  fake.unlock();
  fake.set({ typed: { request: entered.request, value: 'dock-value-12345678' } });
  await page.until(() => !!window.within('[data-said=saved]'));
  const since = fake.log.slice(framesBefore);
  assert.ok(since.some((entry) => entry.op === 'entered' && entry.name === 'DOCK_TOKEN'));
  assert.ok(!since.some((entry) => entry.op === 'put' && entry.name === 'DOCK_TOKEN'));
  assert.deepEqual(page.errors, []);
});

test('the live vault answers on vault.sliccy.ai (smoke)', async (t) => {
  const response = await fetch('https://vault.sliccy.ai/', {
    signal: AbortSignal.timeout(10000),
  }).catch(() => null);
  if (!response) {
    t.skip('vault.sliccy.ai is unreachable from here');
    return;
  }
  assert.equal(response.status, 200);
  assert.match(
    response.headers.get('content-security-policy') ?? '',
    /frame-ancestors[^;]*https:\/\/seven\.sliccy\.ai/
  );
  t.diagnostic('the hello itself is answered only for seven’s origins, which the harness can’t be');
});

test('the vault’s endpoints entries show in Activity as named hosts, never "undefined", a scrub-only mcp entry as sent with no token and no name next to an ordinary mcp entry with its name, server and request, and Unpin shows on a live pin and sends the vault one unpin for its name', async (t) => {
  const now = Date.now();
  const entry = (seq, minutes, fields) => ({
    type: 'endpoints',
    seq,
    id: `audit-${seq}`,
    at: now - minutes * 60000,
    uid: null,
    tag: null,
    ...fields,
  });
  t.after(() => fake.set({ audit: [] }));
  fake.set({
    locked: false,
    secrets: ['HARBOR_MCP_TOKEN', 'TIDE_STATION_TOKEN'],
    audit: [
      entry(16, 1, { type: 'mcp', uid: 0, server: 'tide-mcp', scrubOnly: true }),
      entry(15, 1, {
        type: 'mcp',
        name: 'HARBOR_MCP_TOKEN',
        uid: 1000,
        tag: 'cone',
        server: 'harbor-mcp',
        domain: 'mcp.harbor.example',
        method: 'POST',
        path: '/mcp',
        exit: 'page',
      }),
      entry(14, 2, {
        unpinned: { name: 'TIDE_STATION_TOKEN', server: 'tide-mcp', host: 'mcp.tide.example' },
      }),
      entry(13, 9, {
        pinned: { name: 'HARBOR_MCP_TOKEN', server: 'harbor-mcp', host: 'mcp.harbor.example' },
      }),
      entry(12, 30, { adopted: [{ server: 'harbor-mcp', host: 'mcp.harbor.example' }] }),
      entry(11, 95, {
        purged: [
          {
            provider: 'tide-models',
            host: 'models.tide.example',
            url: 'https://models.tide.example/v1',
          },
        ],
      }),
    ],
  });
  const page = await chrome.page(t);
  await page.init(override(fake.origin));
  await boot(page);
  await page.evaluate(() => document.querySelector('slicc-app').show('settings'));
  const activity = (count) => {
    const deep = (root) => {
      const found = root.querySelector('slicc-secrets');
      if (found) return found;
      for (const element of root.querySelectorAll('*')) {
        const inner = element.shadowRoot && deep(element.shadowRoot);
        if (inner) return inner;
      }
      return null;
    };
    const items = [
      ...(deep(document)?.shadowRoot?.querySelectorAll('ol.audit li[data-seq]') ?? []),
    ].map((item) => ({
      seq: Number(item.dataset.seq),
      type: item.dataset.type,
      text: item.querySelector('.what')?.textContent.replace(/\s+/g, ' ').trim() ?? null,
      unpin: !!item.querySelector('[data-action=unpin]'),
    }));
    return count === undefined || items.length === count ? items : null;
  };
  const rows = await page.within(60000, activity, 6).catch(async (cause) => {
    throw new Error(
      `Activity never listed the 6 entries; it lists ${JSON.stringify(await page.evaluate(activity))}; errors: ${JSON.stringify(page.errors)}`,
      { cause }
    );
  });
  assert.deepEqual(
    rows.map(({ seq, type }) => [seq, type]),
    [
      [16, 'mcp'],
      [15, 'mcp'],
      [14, 'endpoints'],
      [13, 'endpoints'],
      [12, 'endpoints'],
      [11, 'endpoints'],
    ]
  );
  for (const row of rows) assert.doesNotMatch(row.text, /undefined/, row.text);
  assert.deepEqual(
    rows.map(({ unpin }) => unpin),
    [false, false, false, true, false, false]
  );
  assert.equal(rows[0].text, 'Sent with no token to the MCP server tide-mcp by root');
  assert.equal(
    rows[1].text,
    'HARBOR_MCP_TOKEN · Sent to the MCP server harbor-mcp at mcp.harbor.example: POST /mcp, through This page by cone'
  );
  assert.match(rows[2].text, /mcp\.tide\.example/);
  assert.match(rows[3].text, /mcp\.harbor\.example/);
  assert.match(rows[4].text, /mcp\.harbor\.example/);
  assert.match(rows[5].text, /models\.tide\.example/);
  t.diagnostic(JSON.stringify(rows));
  await shoot(page, 'vault-endpoints-activity', { show: 'settings', target: '#secrets-audit' });
  const before = fake.log.length;
  await page.evaluate(() => document.querySelector('slicc-app').show('settings'));
  await page.within(30000, () => {
    const deep = (root) => {
      const found = root.querySelector('slicc-secrets');
      if (found) return found;
      for (const element of root.querySelectorAll('*')) {
        const inner = element.shadowRoot && deep(element.shadowRoot);
        if (inner) return inner;
      }
      return null;
    };
    const unpin = deep(document)?.shadowRoot?.querySelector(
      'li[data-seq="13"] [data-action=unpin]'
    );
    if (!unpin) return false;
    unpin.click();
    return true;
  });
  await logged(() => fake.log.slice(before).some((entry) => entry.op === 'endpoints-fields'));
  const sent = fake.log
    .slice(before)
    .filter((entry) => entry.op === 'endpoints-fields')
    .map((entry) => entry.fields);
  assert.deepEqual(sent, [{ unpin: ['HARBOR_MCP_TOKEN'] }]);
  await page.within(30000, () => {
    const deep = (root) => {
      const found = root.querySelector('slicc-secrets');
      if (found) return found;
      for (const element of root.querySelectorAll('*')) {
        const inner = element.shadowRoot && deep(element.shadowRoot);
        if (inner) return inner;
      }
      return null;
    };
    return !deep(document)?.shadowRoot?.querySelector('li[data-seq="13"] [data-action=unpin]');
  });
  assert.deepEqual(page.errors, []);
});
