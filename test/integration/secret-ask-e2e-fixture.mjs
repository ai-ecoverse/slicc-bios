import assert from 'node:assert/strict';
import { after } from 'node:test';
import { prompt, screen, shows } from './bios.mjs';
import { launch } from './chrome.mjs';

export const chrome = await launch({ vault: false });

after(() => chrome.close());

export const secrets = (page) =>
  page.evaluate(() =>
    document
      .querySelector('slicc-app')
      .model.approvals.list()
      .filter((item) => item.kind === 'secret')
  );

export async function waitFor(label, read, ok, ms = 30000) {
  const deadline = Date.now() + ms;
  let seen = await read();
  while (!ok(seen)) {
    if (Date.now() >= deadline)
      throw new Error(`${label}: not within ${ms} ms; last saw ${JSON.stringify(seen)}`);
    await new Promise((resolve) => setTimeout(resolve, 50));
    seen = await read();
  }
  return seen;
}

export const listed = (page, count) =>
  waitFor(
    `${count} secret approvals listed`,
    () => secrets(page),
    (list) => list.length === count
  );

async function pointerClick(page, box) {
  for (const type of ['mousePressed', 'mouseReleased']) {
    await page.send('Input.dispatchMouseEvent', {
      type,
      x: box.x,
      y: box.y,
      button: 'left',
      clickCount: 1,
    });
  }
}

export const settled = (page) =>
  page.evaluate(() => {
    const { dock } = document.querySelector('slicc-app');
    const id = dock.api.panels
      .map((panel) => panel.id)
      .findLast((panel) => panel.startsWith('terminal:'));
    const terminal = dock.content(id).screen;
    const frames = [];
    const dialogs = [];
    const walk = (root) => {
      for (const element of root.querySelectorAll('*')) {
        if (element.localName === 'iframe' && element.dataset.vault === 'value')
          frames.push(element);
        if (element.localName === 'dialog' && element.dataset.kind === 'secret') {
          dialogs.push({
            approval: element.dataset.approval ?? null,
            gone: element.dataset.gone || null,
            open: element.open,
          });
        }
        if (element.shadowRoot) walk(element.shadowRoot);
      }
    };
    walk(document);
    let active = document.activeElement;
    while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement;
    const describe = (element) => {
      if (!element || element === document || element.nodeType !== 1) return null;
      const data = {};
      for (const attribute of element.attributes ?? []) {
        if (attribute.name.startsWith('data-')) data[attribute.name] = attribute.value;
      }
      return {
        tag: element.localName,
        id: element.id || null,
        ariaLabel: element.getAttribute('aria-label'),
        data,
      };
    };
    const chain = [];
    let node = active;
    let inTerminal = false;
    while (node) {
      if (node === terminal) inTerminal = true;
      if (chain.length < 4) {
        const step = describe(node);
        if (step) chain.push(step);
      }
      if (node === terminal) break;
      if (chain.length >= 4 && inTerminal) break;
      const next = node.parentNode ?? node.host ?? null;
      if (chain.length >= 4) {
        let rest = next;
        while (rest) {
          if (rest === terminal) inTerminal = true;
          rest = rest.parentNode ?? rest.host ?? null;
        }
        break;
      }
      node = next;
    }
    return {
      frames: frames.length,
      dialogs,
      focus: describe(active),
      chain,
      inTerminal,
    };
  });

const controlBox = (page, { approval, action, gone }) =>
  page.evaluate(
    ({ approval, action, gone }) => {
      const walk = (root) => {
        for (const element of root.querySelectorAll('*')) {
          if (
            element.localName === 'dialog' &&
            element.dataset.kind === 'secret' &&
            (!approval || element.dataset.approval === approval) &&
            (gone === undefined || (element.dataset.gone || null) === gone)
          ) {
            const control = element.querySelector(`[data-action="${action}"]`);
            if (control) {
              const rect = control.getBoundingClientRect();
              if (rect.width > 0 && rect.height > 0)
                return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
            }
          }
          if (element.shadowRoot) {
            const found = walk(element.shadowRoot);
            if (found) return found;
          }
        }
        return null;
      };
      return walk(document);
    },
    { approval, action, gone }
  );

export async function denySecret(page, id) {
  await waitFor(
    `the secret dialog’s Deny for ${id}`,
    async () => {
      const list = await secrets(page);
      if (!list.some((item) => item.id === id)) return { listed: false, deny: null };
      const deny = await controlBox(page, { approval: id, action: 'deny' });
      if (deny) await pointerClick(page, deny);
      return { listed: true, deny };
    },
    (state) => !state.listed
  );
}

export async function dismissElsewhere(page) {
  await waitFor(
    'no secret dialog left (Close/Escape if Answered elsewhere)',
    async () => {
      const state = await settled(page);
      if (state.dialogs.length === 0 && state.frames === 0) return state;
      const elsewhere = state.dialogs.find((dialog) => dialog.gone === 'elsewhere');
      if (elsewhere) {
        const close = await controlBox(page, {
          approval: elsewhere.approval,
          action: 'close',
          gone: 'elsewhere',
        });
        if (close) await pointerClick(page, close);
        else await page.press('Escape');
      }
      return state;
    },
    (state) => state.dialogs.length === 0 && state.frames === 0
  );
}

export async function focusTerminal(page) {
  const box = await page.evaluate(() => {
    const { dock } = document.querySelector('slicc-app');
    const id = dock.api.panels
      .map((panel) => panel.id)
      .findLast((panel) => panel.startsWith('terminal:'));
    dock.api.getPanel(id)?.api.setActive();
    const rect = dock.content(id).screen.getBoundingClientRect();
    return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
  });
  await pointerClick(page, box);
}

export async function answered(page, marker) {
  await shows(page, marker);
  await waitFor(
    `the prompt after ${marker}`,
    () => screen(page),
    (text) => text.slice(text.lastIndexOf(marker)).includes(prompt.trim())
  );
  await dismissElsewhere(page);
  await focusTerminal(page);
  await waitFor(
    `focus in the terminal after ${marker}`,
    () => settled(page),
    (state) => state.inTerminal
  );
}

export const onScreen = (page) =>
  page.evaluate(() => {
    const dialogs = [];
    const frames = [];
    const walk = (root) => {
      for (const element of root.querySelectorAll('*')) {
        if (element.localName === 'dialog' && element.dataset.kind === 'secret') {
          dialogs.push({
            approval: element.dataset.approval ?? null,
            gone: element.dataset.gone || null,
            open: element.open,
          });
        }
        if (
          element.localName === 'slicc-vault-value' &&
          element.shadowRoot?.querySelector('iframe[data-vault="value"]')
        )
          frames.push(String(element.request));
        if (element.shadowRoot) walk(element.shadowRoot);
      }
    };
    walk(document);
    return { dialogs, frames };
  });

export const cancels = (fake) =>
  fake.log
    .filter((entry) => entry.role === 'page' && entry.op === 'cancelled')
    .map(({ request, reason }) => ({ request, reason }));

export const SUDO = {
  line: 'sudo -u cone sudo true',
  mark: 'SUDO',
  says: 'the sudo request for /usr/bin/true',
  check(item) {
    assert.equal(item.kind, 'sudo');
    assert.ok(item.id.startsWith('bios:'), item.id);
    assert.deepEqual(
      [item.command, item.target, item.requester, item.always, 'verdict' in item],
      ['/usr/bin/true', 'root', { kind: 'user', name: 'cone', where: 'a terminal' }, false, false]
    );
  },
  shown: (text) => text.includes('/usr/bin/true') && !text.includes('REEF_TOKEN'),
};

export const ASK = {
  line: 'sealed ask REEF_TOKEN',
  mark: 'ASK',
  says: 'the secret ask for REEF_TOKEN',
  check(item) {
    assert.equal(item.kind, 'secret');
    assert.deepEqual(
      [
        item.name,
        item.mode,
        item.requester.kind,
        item.requester.where,
        item.process.exe,
        item.process.argv.slice(1),
      ],
      ['REEF_TOKEN', 'enter', 'user', 'a terminal', '/usr/bin/sealed', ['ask', 'REEF_TOKEN']]
    );
  },
  shown: (text) => text.includes('REEF_TOKEN') && !text.includes('/usr/bin/true'),
};
