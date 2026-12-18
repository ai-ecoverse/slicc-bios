import { after } from 'node:test';
import { launch, VAULT_KEY } from './chrome.mjs';
import { startWww } from './fake-six.mjs';

const chrome = await launch({ tools: false });

const www = await startWww(new URL(chrome.url));

export const { origin, state } = www;

export const asked = state.asked;

after(async () => {
  await www.close();
  await chrome.close();
});

export async function open(t) {
  const page = await chrome.page(t);
  await page.init(
    `() => { if (location.origin === ${JSON.stringify(origin)} && !localStorage.getItem(${JSON.stringify(VAULT_KEY)})) localStorage.setItem(${JSON.stringify(VAULT_KEY)}, ${JSON.stringify(chrome.vault.origin)}); }`
  );
  return page;
}

export async function dialog(page) {
  const seen = [];
  await page.expose('six', (event) => seen.push(event));
  await page.init(() => {
    if (!location.pathname.startsWith('/7/')) return;
    const tell = (event) => window.six(JSON.stringify(event));
    const observer = new MutationObserver((records) => {
      for (const record of records) {
        for (const node of record.removedNodes) {
          if (node.classList?.contains('six-exporter')) {
            tell({
              type: 'removed',
              marker: localStorage.getItem('slicc-os.six'),
              pending: localStorage.getItem('slicc-os.six-import'),
            });
          }
        }
        for (const node of record.addedNodes) {
          if (node.classList?.contains('six-exporter')) tell({ type: 'framed', src: node.src });
        }
        const box = record.target.closest?.('.six');
        if (!box) continue;
        if (record.type === 'attributes' && record.attributeName === 'data-state') {
          tell({ type: 'state', state: box.dataset.state });
        }
        const line = box.querySelector('.six-progress');
        if (record.type === 'childList' && record.target === line) {
          tell({ type: 'progress', text: line.textContent });
        }
      }
    });
    observer.observe(document, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ['data-state'],
    });
  });
  return {
    states: () => seen.filter((event) => event.type === 'state').map((event) => event.state),
    progress: () => seen.filter((event) => event.type === 'progress').map((event) => event.text),
    removed: () => seen.filter((event) => event.type === 'removed'),
    framed: () => seen.filter((event) => event.type === 'framed'),
  };
}

export async function runSix(page) {
  await page.goto(`${origin}/`);
  await page.until(() => document.getElementById('six')?.dataset.ran === 'yes');
}

export function showing(page, state) {
  return page.until(
    (state) =>
      document.querySelector('.six')?.dataset.state === state &&
      document.querySelector('.six').matches(':modal') &&
      'armed' in document.querySelector('.six').dataset &&
      [...document.querySelectorAll('.six .chip')].some((chip) => !chip.hidden),
    state
  );
}

export const storage = (page) =>
  page.evaluate(() => ({
    marker: localStorage.getItem('slicc-os.six'),
    pending: localStorage.getItem('slicc-os.six-import'),
  }));

export const ENTER = { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 };
