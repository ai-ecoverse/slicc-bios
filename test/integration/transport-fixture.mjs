import { createServer } from 'node:http';
import { after } from 'node:test';
import { launch } from './chrome.mjs';

export const chrome = await launch();

export const asked = [];

const named = createServer((req, res) => {
  asked.push(`${req.method} ${req.url}`);
  res.writeHead(200, { 'Access-Control-Allow-Origin': '*' });
  res.end('{}');
});

await new Promise((resolve) => named.listen(0, '127.0.0.1', resolve));

export const NAMED = `http://127.0.0.1:${named.address().port}`;

after(async () => {
  named.close();
  named.closeAllConnections();
  await chrome.close();
});

export const transport = (page) => page.evaluate(() => document.documentElement.dataset.transport);

export const network = (page) =>
  page.evaluate(() => {
    const app = document.querySelector('slicc-app');
    const { route, health, detail, failures } = app.model.network.status();
    const indicator = app.shadowRoot.querySelector('[data-network]')?.dataset.health ?? null;
    return { route, health, detail, failures, indicator };
  });

export const shown = async (page) => {
  await page.until(
    () => !!document.querySelector('slicc-app').shadowRoot.querySelector('[data-network]')
  );
  const { failures, ...rest } = await network(page);
  return rest;
};
