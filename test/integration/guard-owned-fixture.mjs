import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { devtools } from './chrome.mjs';
import { HOST_CDP } from './cli.mjs';
import { linkLaunch } from './guard-link-launch.mjs';
import { linkNode } from './linked-node.mjs';

function ownedSubject(chrome, instance, clean = []) {
  let retirement;
  const stop = async () => {
    try {
      for (const finish of clean.reverse()) await finish();
    } finally {
      const result = await chrome.close();
      assert.equal(result.exited, true, `owned fixture ${result.pid} did not exit`);
    }
  };
  return { instance, retire: () => (retirement ??= stop()) };
}

export async function exclusiveHost(t, path, browserAt, guardHost) {
  const chrome = await browserAt();
  const clean = [];
  let subject;
  try {
    const endpoint = await devtools(chrome);
    subject = ownedSubject(chrome, endpoint.browser, clean);
    t.after(subject.retire);
    const scope = { name: t.name, filePath: t.filePath, after: (finish) => clean.push(finish) };
    const host = await guardHost(scope, path, { owned: { chrome, ...endpoint } });
    return { host, disposableBrowser: subject };
  } catch (error) {
    if (subject) await subject.retire();
    else await chrome.close();
    throw error;
  }
}

export async function linkedSubject(scope, seven, exclusive, browserAt, openReader) {
  const other = await browserAt();
  scope.after(() => other.close());
  const launch = await linkLaunch(other, exclusive);
  const { port, browser } = await devtools(other);
  if (HOST_CDP.includes(port)) throw new Error('link fixture: refusing a host debugging port');
  const reader = await openReader(browser);
  scope.after(() => reader.close());
  const [runtime] = await linkNode(scope, seven, port, `guard-${randomUUID()}`, { launch });
  const disposableBrowser = exclusive ? ownedSubject(other, browser) : undefined;
  return { launch, reader, runtime, disposableBrowser };
}
