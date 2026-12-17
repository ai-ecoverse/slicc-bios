import assert from 'node:assert/strict';
import { env } from 'node:process';
import { test } from 'node:test';
import { actPackage, agentUp, connected, handedOff, ready, vaultReady } from './bios.mjs';
import {
  addServer,
  bearerOf,
  chrome,
  HARBOR,
  HARBOR_TOKEN,
  helpers,
  llm,
  previewed,
  signIns,
} from './chat-fixture.mjs';

const VAULT_PREVIEW = 'https://vault-preview.sliccy.ai';

test('on a pull request’s preview with the real vault, a CIMD sign-in in Settings connects, only root gets its placeholder, and mcpcat info as cone fails with the hint', {
  skip: !previewed,
  timeout: 30 * 60 * 1000,
}, async (t) => {
  assert.ok(env.STAGING_URL, 'this pull request has no preview to run on');
  const seven = new URL(env.STAGING_URL);
  const filled = () =>
    llm.requests.filter(
      (request) => request.url.startsWith(HARBOR) && bearerOf(request) === `Bearer ${HARBOR_TOKEN}`
    ).length;
  const page = await chrome.page(t);
  await page.init(helpers);
  await page.init(() => {
    globalThis.sliccKernelDebug = true;
  });
  await page.goto(seven.href);
  await handedOff(page);
  await ready(page, undefined, { tools: false });
  await agentUp(page);
  await vaultReady(page);
  assert.equal(
    await page.evaluate(
      () => new URL(document.querySelector('iframe[data-vault="core"]').src).origin
    ),
    VAULT_PREVIEW
  );
  await page.until(() => typeof globalThis.sliccKernelClient === 'function');
  const shell = (command, user) =>
    page.evaluate(
      async ({ command, user }) => {
        const client = await globalThis.sliccKernelClient();
        const { status, stdout, stderr } = await client.run(
          ['bash', '-c', command],
          user ? { cwd: `/home/${user}`, user } : { cwd: '/root' }
        );
        return { status, stdout: stdout ?? '', out: `${stdout ?? ''}${stderr ?? ''}` };
      },
      { command, user }
    );
  const sealed = async (request, user) => {
    const { stdout } = await shell(
      `exec 3<>/dev/sealed; printf '%s' '${JSON.stringify(request)}' >&3; cat <&3; exec 3>&-`,
      user
    );
    return JSON.parse(stdout);
  };
  const placeholder = async (user) => {
    const { id } = await sealed(
      { v: 1, op: 'request', kind: 'jerk', jop: 'status', provider: 'mcp:harbor' },
      user
    );
    const end = Date.now() + 30000;
    for (;;) {
      const reply = await sealed({ v: 1, op: 'status', id }, user);
      if (reply.state === 'done') return reply.placeholder;
      assert.ok(Date.now() < end, `the status never finished: ${JSON.stringify(reply)}`);
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
  };
  await page.until(() =>
    document
      .querySelector('slicc-app')
      .model.updates.packages()
      .some((item) => item.id === 'mcpcat' && item.state === 'available')
  );
  assert.equal(await actPackage(page, 'mcpcat', 'install'), 'ok');

  await addServer(page, 'harbor', `${HARBOR}mcp`);
  await page.within(
    60000,
    () =>
      document
        .querySelector('slicc-app')
        .model.settings.accounts()
        .find((item) => item.id === 'mcp:harbor')?.state === 'needs-auth'
  );
  assert.equal(await placeholder(), undefined);
  assert.equal(filled(), 0);

  await page.evaluate(() => {
    document.querySelector('slicc-app').show('settings');
    window.settingsPart('[data-id="mcp:harbor"] [data-action="connect"]').focus();
  });
  await page.press('Enter');
  await connected(page, 'mcp:harbor', 120000);
  assert.deepEqual(signIns, [
    {
      clientId: new URL('oauth/client.json', seven).href,
      redirect: new URL('oauth/mcp-callback', seven).href,
      listed: true,
    },
  ]);
  assert.ok(filled() > 0, 'the vault never filled the token into a request');

  assert.match(await placeholder(), /^fnox_proxy_[0-9a-f]{24}$/);
  assert.equal(await placeholder('cone'), undefined);

  const before = filled();
  const cone = await shell(`mcpcat info ${HARBOR}mcp`, 'cone');
  assert.equal(cone.status, 4, cone.out);
  assert.match(cone.out, /HTTP 401: authentication required\./);
  assert.match(cone.out, /Sign in under Settings › MCP servers\./);
  assert.doesNotMatch(cone.out, /mcpcat login|fnox_proxy_/);
  assert.equal(filled(), before);
});
