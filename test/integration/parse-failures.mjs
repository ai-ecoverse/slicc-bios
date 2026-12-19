import { createHash } from 'node:crypto';
import { env } from 'node:process';

const harnessDebugs = env.SLICC_COVERAGE === '1' || env.SLICC_PROFILE === '1';

const sha = (text) => createHash('sha256').update(text).digest('hex');

export function servedNow(url) {
  const hex = async (bytes) =>
    Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), (byte) =>
      byte.toString(16).padStart(2, '0')
    ).join('');
  const { pathname } = new URL(url);
  const said = (promise) => promise.catch((error) => `unknown (${error?.name ?? 'no reason'})`);
  const response = fetch(url, { cache: 'no-store' }).then(async (answer) => {
    const text = await answer.text();
    const digest = await hex(new TextEncoder().encode(text));
    return `${answer.status} sha256=${digest} length=${text.length}`;
  });
  const file = (async () => {
    let dir = await navigator.storage.getDirectory();
    const parts = pathname.split('/').filter(Boolean);
    const name = parts.pop();
    for (const part of parts) dir = await dir.getDirectoryHandle(part);
    return hex(await (await (await dir.getFileHandle(name)).getFile()).arrayBuffer());
  })();
  const ledger = import('/sw/integrity.js').then(
    async ({ openIntegrity }) => (await (await openIntegrity()).lookup(pathname))?.sha256 ?? 'none'
  );
  return Promise.all([said(response), said(file), said(ledger)]);
}

export async function parseFailures(cdp, page, report, { own = !harnessDebugs } = {}) {
  const failures = [];
  const off = cdp.on(({ method, params }) => {
    if (method !== 'Debugger.scriptFailedToParse' || !params.isModule || !params.url) return;
    const { scriptId, url, hash, length, endLine, endColumn } = params;
    const at = `${new URL(url).pathname} (V8 hash ${hash}, length ${length}, ends at ${endLine + 1}:${endColumn + 1})`;
    failures.push(
      page.send('Debugger.getScriptSource', { scriptId }).then(
        ({ scriptSource }) => ({
          url,
          at,
          parsed: `sha256=${sha(scriptSource)} length=${scriptSource.length}`,
        }),
        (error) => ({ url, at, parsed: `unknown (${error.message.slice(0, 80)})` })
      )
    );
  });
  await page.send('Debugger.enable');
  return async () => {
    off();
    if (own) await page.send('Debugger.disable').catch(() => {});
    for (const { url, at, parsed } of await Promise.all(failures)) {
      const [served, installed, ledger] = (await page
        .evaluate(servedNow, url)
        .catch(() => null)) ?? ['unknown', 'unknown', 'unknown'];
      report(
        `module parse failure: ${at}; parsed ${parsed}; served now ${served}; installed sha256=${installed}; ledger sha256=${ledger}`
      );
    }
  };
}
