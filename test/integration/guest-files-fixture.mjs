import assert from 'node:assert/strict';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { pressDeep } from './bios.mjs';
import { attach, CLI } from './cli.mjs';
import { model } from './fake-hub.mjs';
import { closeAnswered, decide, joined, LABEL, waitsFor } from './follow-guests-fixture.mjs';
import { shoot } from './shots.mjs';

export const SHARED = '/mnt/ref-node/proj';

export const quoted = (text) => `'${text.replaceAll("'", "'\\''")}'`;

export function helpers() {
  const all = (root, selector) => [
    ...root.querySelectorAll(selector),
    ...[...root.querySelectorAll('*')].flatMap(({ shadowRoot }) =>
      shadowRoot ? all(shadowRoot, selector) : []
    ),
  ];
  const text = (root) =>
    [...root.querySelectorAll('*')]
      .map(({ shadowRoot }) => (shadowRoot ? text(shadowRoot) : ''))
      .join(' ') + (root.textContent ?? '');
  addEventListener(
    'pointerdown',
    ({ clientX, clientY }) => {
      window.pressedAt = { x: clientX, y: clientY };
    },
    true
  );
  window.words = (element) => (element ? text(element.shadowRoot ?? element) : '');
  window.guestFile = (path) => all(document, 'slicc-guest-file').find((view) => view.path === path);
  window.guestFilesHere = () => ({
    model: 'guestFolders' in (document.querySelector('slicc-app, slicc-chat')?.model ?? {}),
    buttons: all(document, '[data-surface="guest-files"]').length,
    entries: all(document, 'sp-menu-item[value="guest-files"]').length,
    panels: all(document, 'slicc-guest-files, slicc-guest-file').length,
    named: text(document.body).includes('Guest files'),
    sharing: all(document, '[data-action="share-folder"], [data-action="choose-folder"]').length,
  });
  window.kernel = async (work) => {
    const client = await window.sliccKernelClient();
    try {
      return await work(client);
    } finally {
      await client.close();
    }
  };
}

export const rows = (owner) =>
  owner.evaluate(() =>
    [...window.deep('slicc-guest-files').shadowRoot.querySelectorAll('li[data-path]')].map(
      (row) => [
        row.closest('[data-section]').dataset.section,
        row.dataset.path,
        row.dataset.blocked ?? (row.querySelector('[data-action=accept]') ? 'accept' : 'open'),
      ]
    )
  );

export const gone = (owner, path) =>
  owner.within(
    60000,
    (at) => !window.deep('slicc-guest-files').shadowRoot.querySelector(`li[data-path="${at}"]`),
    path
  );

export const tree = (owner, top) =>
  owner.evaluate(
    (from) =>
      window.kernel(async ({ fs }) => {
        const found = {};
        const walk = async (dir) => {
          for (const name of (await fs.readdir(dir)).sort()) {
            const at = `${dir}/${name}`;
            const { isDirectory, uid } = await fs.lstat(at);
            if (isDirectory) await walk(at);
            else found[at.slice(from.length + 1)] = { text: await fs.readText(at), uid };
          }
        };
        await walk(from);
        return found;
      }),
    top
  );

export const enabled = (owner, selector) =>
  owner.within(
    60000,
    (found) => {
      const button = window.deep(found);
      button?.getRootNode().querySelector('.scroll')?.scrollTo(0, Number.MAX_SAFE_INTEGER);
      return button && !button.hasAttribute('disabled') && !button.hasAttribute('pending');
    },
    selector
  );

const hiddenBy = (owner, selector) =>
  owner.evaluate((found) => {
    const button = window.deep(found);
    const list = button?.closest('.list');
    if (!list) return null;
    const { left, top, bottom, width } = list.getBoundingClientRect();
    const end = Math.min(bottom, innerHeight);
    const at = button.getBoundingClientRect();
    const by = at.bottom > end ? at.bottom - end : Math.min(0, at.top - top);
    return by && { by, was: at.top, x: left + width / 2, y: (top + end) / 2 };
  }, selector);

async function wheelTo(owner, selector) {
  const deadline = Date.now() + 30000;
  for (;;) {
    const hidden = await hiddenBy(owner, selector);
    if (!hidden) return;
    const { by, was, x, y } = hidden;
    const seen = `${selector} is ${Math.round(by)} px outside the visible part of its list`;
    assert.ok(Date.now() < deadline, `${seen} after 30 s of turning the wheel`);
    const deltaY = by + Math.sign(by) * 20;
    await owner.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x, y, deltaX: 0, deltaY });
    await owner
      .within(
        5000,
        (found, top) => window.deep(found)?.getBoundingClientRect().top !== top,
        selector,
        was
      )
      .catch((error) => {
        throw new Error(`${seen}, and the wheel doesn't move it: ${error.message}`);
      });
  }
}

export async function press(owner, selector) {
  await enabled(owner, selector);
  await wheelTo(owner, selector);
  await pressDeep(owner, selector);
}

export async function shot(owner, name, options) {
  await shoot(owner, name, options);
  await owner.evaluate(() => document.querySelector('slicc-app').show('guest-files'));
}

export async function doubleClick(owner, selector) {
  await press(owner, selector);
  const at = await owner.evaluate(() => window.pressedAt);
  for (const type of ['mousePressed', 'mouseReleased'])
    await owner.send('Input.dispatchMouseEvent', { type, ...at, button: 'left', clickCount: 2 });
}

export const views = (owner, path, text) =>
  owner.within(
    60000,
    (at, wanted) => window.words(window.guestFile(at)).includes(wanted),
    path,
    text
  );

export async function open(owner, path, text) {
  await press(owner, `li[data-path="${path}"] .open`);
  for (const line of text.split('\n').filter(Boolean)) await views(owner, path, line);
}

export async function accept(owner, path, text) {
  await open(owner, path, text);
  await press(owner, '.foot [data-action="accept"]');
  await views(owner, path, 'Accepted. The file is now here');
  await gone(owner, path);
}

export async function place(owner, folder) {
  const field = 'swc-text-field[data-action="place-into"]';
  await pressDeep(owner, field);
  await owner.evaluate((at) => window.deep(at, 'input').select(), field);
  await owner.insert(folder);
  await press(owner, '.place [data-action="place"]');
}

export const placed = (owner, folder) =>
  owner.within(60000, (at) => !!window.deep(`.place[data-place="${at}"]`), folder);

export const touch = (owner, path) =>
  owner.evaluate((at) => window.kernel(({ fs }) => fs.writeFile(at, '')), path);

export const hasNone = async (page) =>
  assert.deepEqual(await page.evaluate(() => window.guestFilesHere()), {
    model: false,
    buttons: 0,
    entries: 0,
    panels: 0,
    named: false,
    sharing: 0,
  });

export async function controls({ device, follower, owner }) {
  await model(owner, (network, id) => network.setAccess(id, 'control', true), device);
  await follower.within(60000, () => {
    const { agent, follow } = document.querySelector('slicc-app').model;
    return (
      follow.state().access.control &&
      agent?.send(agent.active(), 'From the linked device').then(
        () => true,
        () => false
      )
    );
  });
  await owner.within(60000, () => {
    const { agent } = document.querySelector('slicc-app').model;
    const id = agent.active();
    return !agent.busy(id) && JSON.stringify(agent.messages(id)).includes('From the linked device');
  });
}

export async function invites({ guest, owner }) {
  const url = await owner.evaluate(async (label) => {
    const { agent, guests } = document.querySelector('slicc-app').model;
    const made = await guests.mint(agent.active(), {
      label,
      expiresAt: Date.now() + 2 * 60 * 60 * 1000,
      gates: { messages: 'user', tools: 'user' },
    });
    return made.url;
  }, LABEL);
  await guest.goto(`/${new URL(url).hash}`);
  await joined(guest);
}

export async function guestDoes({ guest, owner }, words, answer) {
  const last = (kind) =>
    owner.evaluate((wanted) => {
      const { approvals } = document.querySelector('slicc-app').model;
      return approvals.list().find((item) => item.kind === wanted)?.id ?? null;
    }, kind);
  const [message, tool] = [await last('guest-message'), await last('guest-tool')];
  await guest.evaluate((text) => {
    const { agent } = document.querySelector('slicc-chat').model;
    return agent.send(agent.active(), text);
  }, words);
  await decide(owner, await waitsFor(owner, 'guest-message', message), 'once');
  await decide(owner, await waitsFor(owner, 'guest-tool', tool), 'once');
  await guest.within(
    120000,
    (said) => {
      const { agent } = document.querySelector('slicc-chat').model;
      return JSON.stringify(agent.messages(agent.active())).includes(said);
    },
    answer
  );
  await closeAnswered(owner);
}

export async function homeOf(owner) {
  const user = await owner.evaluate(() =>
    window.kernel(async ({ fs }) =>
      (await fs.readdir('/var/guests')).find((name) => name.startsWith('guest-'))
    )
  );
  assert.ok(user, 'the guest has no home folder');
  return `/var/guests/${user}`;
}

export async function links(t, owner, dir) {
  const node = attach(
    CLI,
    ['--signal', 'stdio', '--name', 'ref-node', '--no-kernel', '--mount', `${dir}:proj`],
    { stdio: ['pipe', 'pipe', 'inherit'] }
  );
  t.after(() => node.kill());
  node.stdin.on('error', () => {});
  await owner.expose('sliccLinkSend', (message) =>
    node.stdin.write(`${JSON.stringify(message)}\n`)
  );
  createInterface({ input: node.stdout }).on('line', (line) =>
    owner.evaluate((text) => globalThis.sliccLinkReceive(text), line).catch(() => {})
  );
  await owner.until(() =>
    document
      .querySelector('slicc-app')
      .model.network.status()
      .links?.devices.some(
        ({ folders, state }) =>
          state === 'connected' && folders?.some(({ source }) => source === 'ref-node/proj')
      )
  );
  await model(owner, (network) => network.setExit({ kind: 'direct' }));
  return node;
}

export async function shares(t, owner) {
  const dir = await mkdtemp(join(tmpdir(), 'guest-files-'));
  await writeFile(join(dir, 'theirs.txt'), 'from the host\n');
  const node = await links(t, owner, dir);
  const mounted = await owner.evaluate(() =>
    document.querySelector('slicc-app').model.network.mountFolder('ref-node/proj')
  );
  assert.equal(mounted, SHARED);
  return { dir, node };
}
