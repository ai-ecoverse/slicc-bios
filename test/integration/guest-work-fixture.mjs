import assert from 'node:assert/strict';
import { pressDeep } from './bios.mjs';
import {
  asked,
  closeAnswered,
  decide,
  deep,
  guestSaid,
  joined,
  LABEL,
  plan,
  startPair,
  waitsFor,
} from './follow-guests-fixture.mjs';

export const SWITCH = 'li[data-seat] [data-action="guest-work"]';
export const AGAIN = 'li[data-seat] [data-action="guest-work-again"]';
export const UNTIL_GO = 'for _ in $(seq 600); do [ -e go ] && break; sleep 0.5; done; rm go';

export const notes = (words, id, answer) =>
  plan(
    words,
    id,
    [
      ['write', { path: `${id}.md`, content: `${answer}\n` }],
      ['bash', { command: `cat ${id}.md` }],
    ],
    answer
  );

function helpers() {
  window.chatModel = () => document.querySelector('slicc-app, slicc-chat').model;
  window.toolCalls = () => {
    const { agent } = window.chatModel();
    return agent
      .messages(agent.active())
      .flatMap(({ parts = [] }) => parts)
      .flatMap(({ tool }) => (tool ? [tool] : []));
  };
  window.guestHome = async (path) => {
    const client = await window.sliccKernelClient();
    try {
      const [home] = await client.fs.readdir('/var/guests');
      return !!home && (await client.fs.exists(`/var/guests/${home}/${path}`)) && home;
    } finally {
      await client.close();
    }
  };
}

function named() {
  const before = window.sliccCutoverKernel ?? ((create) => create);
  window.sliccCutoverKernel = (create) => async (options) => {
    const kernel = await before(create)(options);
    const supports = kernel.supports.bind(kernel);
    kernel.supports = (name) => name === 'connect-folders-checked' || supports(name);
    return kernel;
  };
  window.sliccCutoverKernel.protocol = 'slicc7-cutover-v0';
}

export const checksFolders = (owner) =>
  owner.evaluate(() => globalThis.sliccAgentSource().supports('connect-folders-checked'));

export async function pair(t, { hooks, files, checked = true } = {}) {
  const scripts = [hooks, checked !== false && named, helpers]
    .filter(Boolean)
    .map((script) => `(${script})();`);
  const pages = await startPair(t, {
    files,
    init: `() => { ${scripts.join('\n')} }`,
    wanted: async (owner) => checked === null || (await checksFolders(owner)) === checked,
  });
  if (!pages) {
    t.skip(`this kernel ${checked ? 'has no' : 'has'} connect-folders-checked`);
    return null;
  }
  await pages.guest.init(helpers);
  return pages;
}

export async function another(owner) {
  const tab = await owner.tab();
  tab.console = owner.console;
  for (const script of [deep, named, helpers]) await tab.init(script);
  await tab.init(() => {
    globalThis.sliccKernelDebug = true;
    globalThis.sliccTools = false;
  });
  return tab;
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

export const linked = (owner) =>
  owner.within(180000, () => window.chatModel().guests?.list()[0]?.connected === true);

export async function rejoins(guest, restart) {
  await guest.evaluate(() => {
    window.modelBefore = window.chatModel();
  });
  await restart();
  const seen = () => {
    const chat = document.querySelector('slicc-chat');
    return {
      chat: chat.hidden ? 'hidden' : 'shown',
      connection: chat.model === window.modelBefore ? 'the one before the restart' : 'new',
      seat: chat.model?.seat?.label ?? null,
      says: document.querySelector('[data-seat-state]')?.textContent,
    };
  };
  await guest
    .within(
      180000,
      `(label) => {
        const { chat, connection, seat } = (${seen})();
        return chat === 'shown' && connection === 'new' && seat === label;
      }`,
      LABEL
    )
    .catch(async (error) => {
      const state = JSON.stringify(await guest.evaluate(seen));
      throw new Error(`the guest's page has no new connection, but ${state}: ${error.message}`);
    });
}

async function network(owner) {
  await owner.evaluate(() => document.querySelector('slicc-app').show('network'));
  await owner.until(() => !!window.netPanel()?.querySelector('section[data-guests]'));
}

export async function invites({ guest, owner }, { work = true } = {}) {
  await network(owner);
  await press(owner, '[data-action="invite-guest"]');
  await owner.until(
    () =>
      window.invite('dialog[open]') &&
      window.invite('#guest-name') === window.deep('slicc-guest-invite').shadowRoot.activeElement
  );
  await owner.insert(LABEL);
  const offered = await owner.evaluate(() => {
    const own = window.invite('[data-action="guest-work"]');
    const text = window.invite('#guest-work-text')?.textContent.trim();
    return own ? { on: own.checked, disabled: own.disabled, text } : null;
  });
  if (offered?.on && !work) {
    await press(owner, 'dialog [data-action="guest-work"]');
    await owner.until(() => window.invite('[data-action="guest-work"]').checked === false);
  }
  await owner.evaluate(() => window.invite('[data-action=create-guest-link]').click());
  await owner.until(() => !!window.invite('dialog[data-guest-invite=link]'));
  const url = await owner.evaluate(() => window.invite('[data-copy=guest-url]').value);
  await owner.evaluate(() => window.invite('[data-action=done-guest]').click());
  await owner.until(() => !window.deep('slicc-guest-invite'));
  await guest.goto(`/${new URL(url).hash}`);
  await guest.until(() => location.pathname === '/os/join.html' && !location.hash);
  await joined(guest);
  await linked(owner);
  return offered;
}

export async function guestSays({ guest, owner }, text) {
  await guest.evaluate((words) => {
    const { agent } = window.chatModel();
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

export const calls = (owner, from = 0) =>
  owner.evaluate(
    (at) =>
      window
        .toolCalls()
        .slice(at)
        .map(({ name, unasked }) => `${name} ${unasked === true ? 'ran' : 'asked'}`),
    from
  );

export async function agrees(owner, tools) {
  let last = null;
  for (const tool of tools) {
    const item = await waitsFor(owner, 'guest-tool', last);
    assert.equal(item.tool, tool);
    last = item.id;
    await decide(owner, item, 'once');
  }
}

export async function row(owner, state) {
  const seen = () => {
    const work = window.netPanel()?.querySelector('li[data-seat] [data-guest-work]');
    return {
      state: work?.dataset.state,
      on: work?.querySelector('[data-action="guest-work"]').checked,
      disabled: work?.querySelector('[data-action="guest-work"]').disabled,
      text: work?.querySelector('[data-work-text]')?.textContent.trim() ?? null,
      again: !!work?.querySelector('[data-action="guest-work-again"]'),
    };
  };
  await network(owner);
  await owner
    .within(60000, `(wanted) => (${seen})().state === wanted`, state)
    .catch(async (error) => {
      const said = JSON.stringify(await owner.evaluate(seen));
      throw new Error(`the guest's row isn't ${state}, but ${said}: ${error.message}`);
    });
  return owner.evaluate(seen);
}

export const holds = (owner, path) =>
  owner
    .within(120000, (at) => window.guestHome(at), path)
    .catch((error) => {
      throw new Error(`the guest's folder has no ${path}: ${error.message}`);
    });

export async function onlyOwnerReads(guest, words) {
  const seen = await guest.evaluate(() => {
    const text = (root) =>
      [...root.querySelectorAll('*')]
        .map(({ shadowRoot }) => (shadowRoot ? text(shadowRoot) : ''))
        .join(' ') + root.textContent;
    return text(document.querySelector('slicc-chat').shadowRoot);
  });
  const model = await guestSaid(guest);
  assert.match(model, /"tool":/, 'the guest’s chat has no step');
  assert.ok(!model.includes('"unasked"'), 'the guest’s chat marks a step');
  for (const where of [seen, model, ...asked])
    assert.ok(!where.includes(words), `the guest or the model reads “${words}”`);
}
