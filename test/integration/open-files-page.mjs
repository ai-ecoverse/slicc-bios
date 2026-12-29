import { page as drive } from '../../node_modules/@ai-ecoverse/slicc-shared-web/harness/page.mjs';
import { shows } from './bios.mjs';

export const GONE = 'SLICC isn’t showing this file. Open it from SLICC.';

export const finder = () => {
  window.findConfirm = () => {
    const walk = (root) => {
      for (const element of root.querySelectorAll('*')) {
        if (element.localName === 'slicc-confirm') return element;
        const inner = element.shadowRoot && walk(element.shadowRoot);
        if (inner) return inner;
      }
      return null;
    };
    return walk(document);
  };
};

export async function put(page, files) {
  const listed = Object.entries(files).map(([path, content]) => [
    path,
    Buffer.from(content).toString('base64'),
  ]);
  await page.evaluate(async (files) => {
    for (const [path, content] of files) {
      const parts = path.split('/').filter(Boolean);
      const name = parts.pop();
      let dir = await navigator.storage.getDirectory();
      for (const part of parts) dir = await dir.getDirectoryHandle(part, { create: true });
      const writable = await (await dir.getFileHandle(name, { create: true })).createWritable();
      await writable.write(Uint8Array.from(atob(content), (char) => char.charCodeAt(0)));
      await writable.close();
    }
  }, listed);
}

export async function press(page, which) {
  const { x, y } = await page.until((which) => {
    const button = window.findConfirm()?.shadowRoot?.querySelector(`[data-${which}]`);
    const box = button?.getBoundingClientRect();
    return box?.width > 0 && { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  }, which);
  for (const type of ['mousePressed', 'mouseReleased'])
    await page.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 });
}

export async function allowed(page, text, ms = 120000) {
  const seen = await page.within(
    ms,
    (text) => {
      if (window.findConfirm()) return 'asked';
      const { dock } = document.querySelector('slicc-app');
      const id = dock.api.panels.findLast((panel) => panel.id.startsWith('terminal:'))?.id;
      return dock.content(id).screen.textContent.includes(text) && 'done';
    },
    text
  );
  if (seen === 'asked') await press(page, 'action');
  await shows(page, text);
}

export async function pages(cdp) {
  const { targetInfos } = await cdp.send('Target.getTargets');
  return targetInfos.filter((info) => info.type === 'page');
}

export async function shownTab(chrome, name, ms = 60000) {
  const deadline = Date.now() + ms;
  for (;;) {
    const open = await pages(chrome.cdp);
    const tab = open.find(
      ({ url }) => url.includes('/__slicc/shown/') && decodeURIComponent(url).endsWith(`/${name}`)
    );
    if (tab) return tab;
    if (Date.now() > deadline)
      throw new Error(
        `no tab shows ${name} within ${ms} ms; the pages: ${open.map(({ url }) => url || 'no URL yet').join(', ')}`
      );
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

export async function attached(chrome, { targetId }) {
  const { sessionId } = await chrome.cdp.send('Target.attachToTarget', { targetId, flatten: true });
  const tab = drive(chrome.cdp, { sessionId, targetId }, { url: chrome.url }, 60000);
  await tab.send('Page.enable');
  await tab.send('Runtime.enable');
  return tab;
}

export async function says(tab, text) {
  try {
    await tab.until((text) => document.body?.textContent.includes(text), text);
  } catch (error) {
    const seen = await tab
      .evaluate(() => `${location.href}: ${document.body?.textContent.slice(0, 300)}`)
      .catch((failed) => failed.message);
    throw new Error(`the tab never said ${text}, last saw ${seen}`, { cause: error });
  }
}
