import { after } from 'node:test';
import { launch } from './chrome.mjs';

export const chrome = await launch({ timeout: 120000, agent: true });

export const TREES = ['/opt/agent', '/node_modules'];

export const SCAN = 5 * 60 * 1000;

after(() => chrome.close());

export const color = (page, value) =>
  page.evaluate((value) => {
    const app = document.querySelector('slicc-app');
    if (app.color !== value) app.toggleColor();
  }, value);

export async function narrow(page, show) {
  await page.send('Emulation.setDeviceMetricsOverride', {
    width: 420,
    height: 800,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await page.until(() => document.querySelector('slicc-app').screen === 'phone');
  await show();
}

export async function wide(page) {
  await page.send('Emulation.clearDeviceMetricsOverride');
  await page.until(() => document.querySelector('slicc-app').screen === 'desktop');
}
