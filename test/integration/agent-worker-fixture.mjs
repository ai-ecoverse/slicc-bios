import { after } from 'node:test';
import { agentUp } from './bios.mjs';
import { launch } from './chrome.mjs';

export const chrome = await launch({ tools: false, agent: true, timeout: 120000 });

after(() => chrome.close());

export const DIST = 'opt/agent/node_modules/@ai-ecoverse/slicc-agent/dist';

const WORKER = `${DIST}/agent-worker.js`;

export const swap = (page, text, path = WORKER) =>
  page.evaluate(
    async (path, text) => {
      const names = path.split('/');
      const name = names.pop();
      let dir = await navigator.storage.getDirectory();
      for (const part of names) dir = await dir.getDirectoryHandle(part);
      if (text === undefined) {
        await dir.removeEntry(name).catch(() => {});
        return null;
      }
      const handle = await dir.getFileHandle(name, { create: true });
      const was = await (await handle.getFile()).text();
      if (text !== null) {
        const writable = await handle.createWritable();
        await writable.write(text);
        await writable.close();
      }
      return was;
    },
    path,
    text
  );

export const row = (page) =>
  page.evaluate(() => {
    const { updates, agent } = document.querySelector('slicc-app').model;
    const item = updates.list().find((entry) => entry.id === 'agent');
    return {
      state: item?.state ?? null,
      error: item?.error ?? null,
      actions: item?.actions ?? [],
      cones: agent?.list?.().length ?? 0,
    };
  });

export const up = async (page, label) => {
  await agentUp(page, { label });
  await page.until(() => document.querySelector('slicc-app').model.agent.list().length > 0);
};
