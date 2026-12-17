import assert from 'node:assert/strict';
import { after } from 'node:test';
import { agentUp, pressDeep, ready } from './bios.mjs';
import { launch, VAULT_KEY } from './chrome.mjs';
import { startWww } from './fake-six.mjs';

const chrome = await launch({ tools: false, agent: true, timeout: 60000 });

const www = await startWww(new URL(chrome.url));

export const { origin, state } = www;

after(async () => {
  await www.close();
  await chrome.close();
});

export const sh = (page, command) =>
  page.evaluate(async (command) => {
    const client = await globalThis.sliccKernelClient();
    const { status, stdout, stderr } = await client.run(['bash', '-c', command], { cwd: '/root' });
    return { status, out: `${stdout}${stderr}` };
  }, command);

export async function moved(t, { dismissed = null } = {}) {
  const page = await chrome.page(t);
  await page.init(
    `() => { globalThis.sliccKernelDebug = true; if (location.origin === ${JSON.stringify(origin)} && !localStorage.getItem(${JSON.stringify(VAULT_KEY)})) localStorage.setItem(${JSON.stringify(VAULT_KEY)}, ${JSON.stringify(chrome.vault.origin)}); }`
  );
  await page.goto(`${origin}/`);
  await page.until(() => document.getElementById('six')?.dataset.ran === 'yes');
  if (dismissed) {
    await page.evaluate(
      (dismissed) => localStorage.setItem('slicc-os.notices.dismissed', JSON.stringify(dismissed)),
      dismissed
    );
  }
  await page.goto(`${origin}/7/`);
  await page.within(
    15 * 60 * 1000,
    () =>
      document.querySelector('.six')?.dataset.state === 'asking' &&
      document.querySelector('.six').open &&
      'armed' in document.querySelector('.six').dataset
  );
  await pressDeep(page, '.six-move');
  await ready(page);
  const dir = await page.evaluate(() => localStorage.getItem('slicc-os.six-import'));
  assert.match(dir, /^\/slicc-v6-upgrade\/[0-9a-f-]{36}\/$/);
  await agentUp(page);
  return { page, dir };
}

export const pressNotice = (page, selector) =>
  page.within(
    60000,
    (selector) => {
      const find = (root) => {
        const hit = root.querySelector(selector);
        if (hit) return hit;
        for (const node of root.querySelectorAll('*')) {
          const inner = node.shadowRoot && find(node.shadowRoot);
          if (inner) return inner;
        }
        return null;
      };
      const target = find(document);
      if (!target?.getBoundingClientRect().width) return false;
      target.click();
      return true;
    },
    selector
  );

export const listed = (page) =>
  page.evaluate(
    () =>
      document
        .querySelector('slicc-app')
        ?.model?.notices?.list()
        .some(({ id }) => id === 'six-import') ?? false
  );
