import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { pressDeep } from './bios.mjs';
import {
  closeAnswered,
  decide,
  deep,
  joined,
  LABEL,
  startPair,
  waitsFor,
} from './follow-guests-fixture.mjs';
import { shoot } from './shots.mjs';

export const ROW = 'li[data-seat]';
export const SWITCH = `${ROW} [data-action="guest-work"]`;
export const AGAIN = `${ROW} [data-action="guest-work-again"]`;

export function marks() {
  const spawn = window.Worker;
  window.agentWorkers = [];
  window.Worker = class extends spawn {
    constructor(url, options) {
      super(url, options);
      if (options?.name === 'slicc-agent') window.agentWorkers.push(this);
    }
  };
  window.allText = (root) =>
    [...root.querySelectorAll('*')]
      .map(({ shadowRoot }) => (shadowRoot ? window.allText(shadowRoot) : ''))
      .join(' ') + (root.textContent ?? '');
  window.kernel = async (work) => {
    const client = await window.sliccKernelClient();
    try {
      return await work(client);
    } finally {
      await client.close();
    }
  };
  window.chatModel = () => document.querySelector('slicc-app, slicc-chat').model;
  window.toolCalls = () => {
    const { agent } = window.chatModel();
    return agent
      .messages(agent.active())
      .flatMap(({ parts = [] }) => parts)
      .flatMap(({ tool }) => (tool ? [tool] : []));
  };
}

export async function press(page, selector) {
  await closeAnswered(page);
  await page.until((found) => {
    const button = window.deep(found);
    button?.scrollIntoView({ block: 'center' });
    return !!button;
  }, selector);
  await pressDeep(page, selector);
}

export const network = async (owner) => {
  await owner.evaluate(() => document.querySelector('slicc-app').show('network'));
  await owner.until(() => !!window.netPanel()?.querySelector('section[data-guests]'));
};

export async function invites({ guest, owner }, { work = true, shots } = {}) {
  await network(owner);
  await press(owner, '[data-action="invite-guest"]');
  await owner.until(
    () =>
      window.invite('dialog[open]') &&
      window.invite('#guest-name') === window.deep('slicc-guest-invite').shadowRoot.activeElement
  );
  await owner.insert(LABEL);
  const offered = await owner.evaluate(() => ({
    checked: window.invite('[data-action="guest-work"]')?.checked ?? null,
    disabled: window.invite('[data-action="guest-work"]')?.disabled ?? null,
    label: window.invite('[data-action="guest-work"]')?.textContent.trim() ?? null,
    text: window.invite('#guest-work-text')?.textContent.trim() ?? null,
  }));
  await shots?.();
  if (offered.checked !== null && offered.checked !== work) {
    await press(owner, 'dialog [data-action="guest-work"]');
    await owner.until(
      (wanted) => window.invite('[data-action="guest-work"]').checked === wanted,
      work
    );
  }
  const chosen = await owner.evaluate(() => window.invite('#guest-work-text')?.textContent.trim());
  await owner.evaluate(() => window.invite('[data-action=create-guest-link]').click());
  await owner.until(() => !!window.invite('dialog[data-guest-invite=link]'));
  const { hash } = new URL(
    await owner.evaluate(() => window.invite('[data-copy=guest-url]').value)
  );
  await owner.evaluate(() => window.invite('[data-action=done-guest]').click());
  await owner.until(() => !window.deep('slicc-guest-invite'));
  await guest.goto(`/${hash}`);
  await guest.until(() => location.pathname === '/os/join.html' && !location.hash);
  await joined(guest);
  await linked(owner);
  return { offered, chosen };
}

export async function pair(t, { hooks, before, ...options } = {}) {
  const scripts = [before, hooks, marks].filter(Boolean).map((script) => `(${script})();`);
  const pages = await startPair(t, { ...options, init: `() => { ${scripts.join('\n')} }` });
  await pages.guest.init(marks);
  return pages;
}

export async function another(owner) {
  const tab = await owner.tab();
  tab.console = owner.console;
  for (const script of [deep, marks]) await tab.init(script);
  await tab.init(() => {
    globalThis.sliccKernelDebug = true;
    globalThis.sliccTools = false;
  });
  return tab;
}

export const linked = (owner) =>
  owner.within(180000, () => window.chatModel().guests?.list()[0]?.connected === true);

export const says = (owner, text) =>
  owner.evaluate((words) => {
    const { agent } = window.chatModel();
    void agent.send(agent.active(), words);
  }, text);

export async function guestSays({ guest, owner }, text) {
  await guest.until(() => document.querySelector('slicc-chat').model?.agent);
  await guest.evaluate((words) => {
    const { agent } = document.querySelector('slicc-chat').model;
    return agent.send(agent.active(), words);
  }, text);
  await decide(owner, await waitsFor(owner, 'guest-message'), 'once');
}

export const answered = (page, text) =>
  page.within(
    180000,
    (words) => {
      const { agent } = window.chatModel();
      const id = agent.active();
      return !agent.busy(id) && JSON.stringify(agent.messages(id)).includes(words);
    },
    text
  );

export const calls = (page) =>
  page.evaluate(() =>
    window.toolCalls().map(({ name, unasked, status }) => [name, unasked === true, status])
  );

export const reviews = (owner) =>
  owner.evaluate(() => {
    const { approvals } = window.chatModel();
    return [...approvals.list(), ...approvals.history().map(({ approval }) => approval)]
      .filter(({ kind }) => kind !== 'guest-message')
      .map(({ kind, tool }) => [kind, tool ?? null]);
  });

export const row = (owner) =>
  owner.evaluate((found) => {
    const seat = window.netPanel()?.querySelector(found);
    const work = seat?.querySelector('[data-guest-work]');
    return {
      seat: window.chatModel().guests.list()[0]?.work ?? null,
      shown: work
        ? {
            state: work.dataset.state,
            on: work.querySelector('[data-action="guest-work"]').checked,
            disabled: work.querySelector('[data-action="guest-work"]').disabled,
            text: work.querySelector('[data-work-text]')?.textContent.trim() ?? null,
            again:
              work.querySelector('[data-action="guest-work-again"]')?.textContent.trim() ?? null,
          }
        : null,
    };
  }, ROW);

export async function works(owner, state) {
  await network(owner);
  await owner
    .within(
      60000,
      (found, wanted) =>
        window.netPanel().querySelector(`${found} [data-guest-work]`)?.dataset.state === wanted,
      ROW,
      state
    )
    .catch(async (error) => {
      throw new Error(`the row never said ${state}: ${JSON.stringify(await row(owner))} ${error}`);
    });
  return row(owner);
}

export const review = async (owner, last) => {
  const item = await waitsFor(owner, 'guest-tool', last?.id ?? null).catch(async (error) => {
    throw new Error(`${error.message}\ncalls: ${JSON.stringify(await calls(owner))}`);
  });
  return item;
};

export const holds = (owner, path) =>
  owner.within(
    120000,
    (at) =>
      window.kernel(async ({ fs }) => {
        const [home] = await fs.readdir('/var/guests');
        return home && (await fs.exists(`/var/guests/${home}/${at}`)) && `/var/guests/${home}`;
      }),
    path
  );

export async function opened(owner) {
  await owner.evaluate(() => document.querySelector('slicc-app').show('chat'));
  await owner.until(() => {
    const chat = window.deep('slicc-chat').shadowRoot;
    const all = [...chat.querySelectorAll('swc-response-status')];
    for (const status of all) if (!status.open) status.click();
    return all.length > 0 && all.every(({ open }) => open);
  });
}

export const unasked = (owner) =>
  owner.evaluate(() => {
    const chat = window.deep('slicc-chat').shadowRoot;
    return {
      steps: [...chat.querySelectorAll('swc-response-status-step')].map((step) => [
        step.dataset.tool,
        step.querySelector('[data-unasked]')?.textContent.trim() ?? null,
      ]),
      lines: [...chat.querySelectorAll('slicc-status-label')].map(({ note, text }) => [text, note]),
    };
  });

export const quiet = (owner) =>
  owner.evaluate(() => {
    const { notices } = window.chatModel();
    for (const { id } of notices.list()) notices.dismiss(id);
  });

export async function shot(owner, name, options) {
  await quiet(owner);
  await closeAnswered(owner);
  await shoot(owner, name, options);
}

export async function guestShot(guest, name) {
  for (const value of ['light', 'dark']) {
    await guest.send('Emulation.setEmulatedMedia', {
      features: [{ name: 'prefers-color-scheme', value }],
    });
    await guest.until(
      (wanted) => document.querySelector('.swc-theme').classList.contains(`swc-theme--${wanted}`),
      value
    );
    const { data } = await guest.send('Page.captureScreenshot', { format: 'png' });
    await writeFile(new URL(`${name}-${value}.png`, guest.dir), Buffer.from(data, 'base64'));
  }
  await guest.send('Emulation.setEmulatedMedia', { features: [] });
}

export async function noMarks(guest) {
  assert.deepEqual(
    await guest.evaluate(() => ({
      model: JSON.stringify(window.toolCalls()).includes('unasked'),
      page: /without asking/i.test(window.allText(document.querySelector('slicc-chat').shadowRoot)),
      calls: window.toolCalls().length > 0,
    })),
    { model: false, page: false, calls: true }
  );
}

export const policy = (owner, guests) =>
  owner.evaluate(async (change) => {
    const { joinSwitchboard } = await import('/os/tabs.js');
    const { connectAgent } = await import(
      '/opt/agent/node_modules/@ai-ecoverse/slicc-agent/dist/page.js'
    );
    const board = await joinSwitchboard({ visible: false });
    const { agent } = await board.ports(['agent']);
    const connection = await connectAgent(agent);
    try {
      const { policy, error } = await connection.control.approvalPolicySet({ guests: change });
      return error ?? policy.guests.freeWork;
    } finally {
      connection.close();
    }
  }, guests);
