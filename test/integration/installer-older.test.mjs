import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { ready, watch } from './bios.mjs';
import { launch } from './chrome.mjs';

const chrome = await launch({ tools: false, timeout: 120000 });
after(() => chrome.close());

const INERT = '/installer-older.html';
const OLDER = `
const asked = [];
let finish;
onconnect = ({ ports: [port] }) => {
  port.onmessage = ({ data: { id, op } }) => {
    if (op === 'asked') return port.postMessage({ id, result: asked });
    asked.push(op);
    if (op === 'finish') return finish();
    if (op !== 'packages') return port.postMessage({ id, result: { born: 1, connections: 9 } });
    navigator.locks
      .request('slicc-packages', () => {
        port.postMessage({ id, progress: { note: 'running' } });
        return new Promise((resolve) => (finish = resolve));
      })
      .then(() => port.postMessage({ id, result: 'finished' }));
  };
};
`;

function start() {
  const { port } = new SharedWorker('/installer.js', 'slicc-installer');
  window.older = { port, said: [] };
  port.onmessage = ({ data }) => window.older.said.push(data);
  port.postMessage({ id: 1, op: 'packages' });
}

test('a tab that keeps an older installer running doesn’t hand it to a new BIOS or UI: they start their own, which waits until the older one has finished its install', {
  timeout: 10 * 60 * 1000,
}, async (t) => {
  const older = await chrome.page(t);
  t.after(() => {
    for (const path of [INERT, '/installer.js']) chrome.overrides.delete(path);
  });
  chrome.overrides.set(INERT, '<!doctype html><title>installer-older</title>');
  chrome.overrides.set('/installer.js', OLDER);
  await older.goto(INERT);
  await older.evaluate(start);
  await older.within(30000, () => window.older.said.some(({ progress }) => progress));
  chrome.overrides.delete('/installer.js');

  const page = await older.tab();
  const bios = await watch(page);
  await page.goto('/');
  await page.within(60000, () =>
    /^waiting \d+ s for another install of the packages \(held by another SLICC tab\)/.test(
      document.querySelector('[data-step="packages"] output')?.value ?? ''
    )
  );
  await older.evaluate(() => window.older.port.postMessage({ id: 2, op: 'finish' }));
  assert.deepEqual(
    await older.within(30000, () => window.older.said.find(({ id, result }) => id === 1 && result)),
    { id: 1, result: 'finished' }
  );
  await ready(page, undefined, { tools: false });
  assert.match(bios.texts('installer').at(-1), /^connection #1$/);

  const born = await page.evaluate(async () => {
    const { installer } = await import('/os/update.js');
    return (await installer('hello')).born;
  });
  assert.ok(born > 1, `the UI’s installer was born at ${born}`);
  await older.evaluate(() => window.older.port.postMessage({ id: 3, op: 'asked' }));
  assert.deepEqual(
    await older.within(30000, () => window.older.said.find(({ id }) => id === 3)?.result),
    ['packages', 'finish'],
    'only its own tab asked the older installer for anything'
  );
});
