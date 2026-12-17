import { policySeeded } from './policy-seeded.mjs';

export function forwardPage(chrome, vault) {
  function traceVault(t) {
    const requests = new Map();
    const stop = chrome.cdp.on(({ method, params, sessionId }) => {
      const key = `${sessionId}:${params?.requestId}`;
      if (method === 'Network.requestWillBeSent') {
        const url = new URL(params.request.url);
        if (url.origin !== vault.origin) return;
        requests.set(key, { path: url.pathname, startedAt: Date.now() });
      }
      const request = requests.get(key);
      if (!request) return;
      if (method === 'Network.responseReceived') request.status = params.response.status;
      if (method === 'Network.loadingFinished') request.finishedAt = Date.now();
      if (method === 'Network.loadingFailed') {
        request.failedAt = Date.now();
        request.cancelled = params.canceled === true;
        request.error = /^net::[A-Z_]+$/.test(params.errorText) ? params.errorText : 'failed';
      }
    });
    t.after(stop);
    return () => [...requests.values()];
  }

  async function opened(t, { calls = false } = {}) {
    const page = await chrome.page(t);
    const network = traceVault(t);
    t.after(() => t.diagnostic(JSON.stringify(vault.evidence())));
    if (calls)
      await page.init(`() => {
        if (location.origin !== ${JSON.stringify(new URL(chrome.url).origin)}) return;
        const seen = [];
        globalThis.sliccVaultCalls = seen;
        const post = MessagePort.prototype.postMessage;
        MessagePort.prototype.postMessage = function (message, ...rest) {
          if (message?.v === 1 && (message.op === 'classify' || message.op === 'forward')) {
            const url = String(message.url ?? message.head?.url ?? '');
            seen.push({
              op: message.op,
              keys: Object.keys(message).sort().join(','),
              host: URL.parse(url)?.host ?? null,
              path: URL.parse(url)?.pathname ?? null,
              query: url.includes('?'),
              headers: Array.isArray(message.head?.headers),
              body: Object.hasOwn(message, 'body'),
            });
          }
          return post.call(this, message, ...rest);
        };
      }`);
    await page.init(`() => {
      if (location.origin === ${JSON.stringify(new URL(chrome.url).origin)}) {
        localStorage.setItem('slicc-os.vault-origin', ${JSON.stringify(vault.origin)});
        localStorage.setItem('slicc-os.users', 'enforce');
        globalThis.sliccKernelDebug = true;
      }
    }`);
    await page.goto('/');
    await page.within(
      120000,
      () => location.pathname === '/os/' && typeof globalThis.sliccKernelClient === 'function'
    );
    await page
      .within(
        60000,
        () =>
          document.querySelector('slicc-app')?.model?.vault?.status()?.capabilities?.forward === 1
      )
      .catch(async (error) => {
        const state = await page.evaluate(() => {
          const vault = document.querySelector('slicc-app')?.model?.vault;
          return {
            connection: vault?.diagnostics(),
            availability: vault?.availability(),
            frameOrigin: document.querySelector('iframe[data-vault=core]')?.src
              ? new URL(document.querySelector('iframe[data-vault=core]').src).origin
              : null,
            now: Date.now(),
          };
        });
        throw new Error(
          `the real vault did not advertise forwarding: ${JSON.stringify({ ...state, network: network(), deployment: vault.evidence() })}; ${error.message}`
        );
      });
    await page
      .within(120000, async () => {
        const client = await globalThis.sliccKernelClient();
        try {
          const result = await client.run(['curl', '--version'], { cwd: '/' });
          globalThis.sliccCurlSeedState = {
            status: result.status,
            stdout: result.stdout?.slice(0, 160),
            stderr: result.stderr?.slice(0, 160),
          };
          return result.status === 0 && /^curl\s/.test(result.stdout ?? '');
        } finally {
          await client.close();
        }
      })
      .catch(async (error) => {
        const state = await page.evaluate(() => globalThis.sliccCurlSeedState);
        throw new Error(
          `curl was not installed before the forwarding row: ${JSON.stringify(state)}; ${error.message}`
        );
      });
    await policySeeded(page);
    await page
      .within(60000, () => {
        const files = document.querySelector('slicc-app').model.vault.status()?.policy ?? [];
        return ['/etc/fnox/config.toml', '/etc/slicc/secrets-policy.toml'].every((path) =>
          files.some(
            (file) =>
              file.path === path &&
              file.accepted === true &&
              file.absent !== true &&
              file.paused !== true &&
              typeof file.sha256 === 'string'
          )
        );
      })
      .catch(async (error) => {
        const files = await page.evaluate(
          () => document.querySelector('slicc-app').model.vault.status()?.policy
        );
        throw new Error(
          `the real vault did not acknowledge the trusted policy seed: ${JSON.stringify(files)}; ${error.message}`
        );
      });
    return page;
  }

  async function shell(page, command, env = {}) {
    return page.evaluate(
      async ({ command, env }) => {
        const client = await globalThis.sliccKernelClient();
        try {
          return await client.run(['bash', '-c', command], { cwd: '/', env });
        } finally {
          await client.close();
        }
      },
      { command, env }
    );
  }

  async function record(page, name, value, options = {}) {
    return page.evaluate(
      async ({ name, value, options }) => {
        const was = globalThis.sliccValueEntry;
        globalThis.sliccValueEntry = false;
        const sealing = document
          .querySelector('slicc-app')
          .model.vault.put(name, value, undefined, options);
        globalThis.sliccValueEntry = was;
        return sealing;
      },
      { name, value, options }
    );
  }

  return { opened, shell, record };
}
