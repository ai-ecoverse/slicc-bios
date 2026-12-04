import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { PROTECTED } from '../../src/seed/guard.js';

export async function downloadRefusal(open) {
  await assert.rejects(
    async () => (await open()).close(),
    (error) =>
      error.message
        .split('\n')
        .some((line) => line.endsWith(`Protocol error (Browser.setDownloadBehavior): ${PROTECTED}`))
  );
}

export async function playwrightConnection(run, endpoint) {
  await run('connect: defaults', () => downloadRefusal(() => chromium.connectOverCDP(endpoint)));
  return run('connect: noDefaults:true', () =>
    chromium.connectOverCDP(endpoint, { noDefaults: true })
  );
}

export async function puppeteerContext(run, connected, url) {
  const other = await run('newContext', () => connected.createBrowserContext());
  try {
    const second = await run('newContext newPage', () => other.newPage());
    await run('newContext goto', () => second.goto(url));
    assert.equal(await second.title(), 'page');
  } finally {
    await run('newContext close', () => other.close());
  }
}
