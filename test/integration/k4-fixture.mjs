import assert from 'node:assert/strict';
import { after } from 'node:test';
import { ready } from './bios.mjs';
import { launch } from './chrome.mjs';

export const chrome = await launch();

after(() => chrome.close());

export const rootShell = ['slicc:/home# '];

export async function read(page, path) {
  return page.evaluate(async (path) => {
    let dir = await navigator.storage.getDirectory();
    const names = path.split('/');
    const name = names.pop();
    try {
      for (const part of names) dir = await dir.getDirectoryHandle(part);
      return await (await (await dir.getFileHandle(name)).getFile()).text();
    } catch {
      return '';
    }
  }, path);
}

export async function bootIn(page, mode) {
  await page.goto(`/#users=${mode}`);
  await ready(page, rootShell);
  assert.equal(await page.evaluate(() => document.documentElement.dataset.users), mode);
}

export async function decide(page, decision) {
  const [approval] = await page.until(() => {
    const list = document.querySelector('slicc-app').model.approvals.list();
    return list.length ? list : null;
  });
  await page.until(
    (id, decision) => {
      const find = (root) => {
        const found = root.querySelector('slicc-approvals');
        if (found) return found;
        for (const element of root.querySelectorAll('*')) {
          const inner = element.shadowRoot && find(element.shadowRoot);
          if (inner) return inner;
        }
        return null;
      };
      const list = document.querySelector('slicc-app').model.approvals.list();
      if (!list.some((item) => item.id === id)) return true;
      const dialog = find(document)?.shadowRoot?.querySelector(`dialog[data-approval="${id}"]`);
      dialog?.querySelector('[data-action="full-command"][aria-expanded="false"]')?.click();
      dialog?.querySelector('[data-command], [data-summary]')?.scrollIntoView({ block: 'end' });
      dialog?.querySelector(`[data-action="${decision}"]`)?.click();
      return false;
    },
    approval.id,
    decision
  );
  return approval;
}

export async function logged(page, path) {
  await page.until(async (path) => {
    let dir = await navigator.storage.getDirectory();
    try {
      for (const part of ['var', 'log', 'slicc']) dir = await dir.getDirectoryHandle(part);
      const text = await (await (await dir.getFileHandle('denials.log')).getFile()).text();
      return text.includes(`"path":"${path}"`);
    } catch {
      return false;
    }
  }, path);
  return (await read(page, 'var/log/slicc/denials.log'))
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line))
    .filter((line) => line.path === path);
}

const shade = (page, value) =>
  page.evaluate((value) => {
    const app = document.querySelector('slicc-app');
    if (app.color !== value) app.toggleColor();
  }, value);

export async function shoot(page, name) {
  await page.evaluate(() => document.querySelector('slicc-app').show('chat'));
  await shade(page, 'light');
  await page.screenshot(new URL(`${name}-light.png`, page.dir));
  await shade(page, 'dark');
  await page.screenshot(new URL(`${name}-dark.png`, page.dir));
  await shade(page, 'light');
  await page.send('Emulation.setDeviceMetricsOverride', {
    width: 420,
    height: 800,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await page.until(() => document.querySelector('slicc-app').screen === 'phone');
  await page.evaluate(() => document.querySelector('slicc-app').show('chat'));
  await new Promise((resolve) => setTimeout(resolve, 500));
  await page.screenshot(new URL(`${name}-420.png`, page.dir));
  await page.send('Emulation.clearDeviceMetricsOverride');
  await page.until(() => document.querySelector('slicc-app').screen === 'desktop');
}
