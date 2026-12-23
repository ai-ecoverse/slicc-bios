import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { test } from 'node:test';
import { pressDeep } from './bios.mjs';
import { attach, CLI } from './cli.mjs';
import { model } from './fake-hub.mjs';
import {
  closeAnswered,
  decide,
  joined,
  LABEL,
  script,
  startPair,
  waitsFor,
  watchOnly,
} from './follow-guests-fixture.mjs';
import { shoot } from './shots.mjs';

const GIFT = 'The gift is a telescope.';
const FOLDER = '/home/cone/from-guests';
const SHARED = '/mnt/ref-node/proj';
const OWN = 'The owner’s draft.\n';
const SECOND = 'The guest’s second draft.\n';
const CHANGED = 'It has changed since you opened it. Open it again.';
const CLASH =
  'A folder has this name, a name there differs only in upper and lower case, or a link is on the way.';

const FILES = {
  'AGENTS.md': 'Answer in short sentences.\n',
  'draft.md': 'The guest’s first draft.\n',
  'ideas/plan.md': 'Bake, wrap, sing.\n',
  'junk.md': 'Scribbles.\n',
  'later.md': 'More to come.\n',
  'list.md': 'Candles, cups, plates.\n',
  'notes.md': 'Zwei Kannen Tee, drei Löffel Zucker, no newline at the end',
  'skills/tidy/SKILL.md': '---\nname: tidy\ndescription: Tidies up.\n---\nTidy up.\n',
};

const quoted = (text) => `'${text.replaceAll("'", "'\\''")}'`;

const MAKE = [
  'cd ~ && mkdir -p ideas skills/tidy',
  ...Object.entries(FILES).map(([path, text]) => `printf %s ${quoted(text)} > ${path}`),
  '(',
  'until [ -e .link ]; do sleep 0.2; done',
  'rm later.md; ln -s /home/cone/gift.txt later.md',
  'until [ -e .change ]; do sleep 0.2; done',
  `printf %s ${quoted(SECOND)} > draft.md`,
  ') > /dev/null 2>&1 & disown',
  'id -un',
].join('\n');

script('Make some files', 'guest-make', MAKE, 'Done making.');

function helpers() {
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

const rows = (owner) =>
  owner.evaluate(() =>
    [...window.deep('slicc-guest-files').shadowRoot.querySelectorAll('li[data-path]')].map(
      (row) => [
        row.closest('[data-section]').dataset.section,
        row.dataset.path,
        row.dataset.blocked ?? (row.querySelector('[data-action=accept]') ? 'accept' : 'open'),
      ]
    )
  );

const gone = (owner, path) =>
  owner.within(
    60000,
    (at) => !window.deep('slicc-guest-files').shadowRoot.querySelector(`li[data-path="${at}"]`),
    path
  );

const tree = (owner, top) =>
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

const enabled = (owner, selector) =>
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

async function press(owner, selector) {
  await enabled(owner, selector);
  await wheelTo(owner, selector);
  await pressDeep(owner, selector);
}

async function shot(owner, name, options) {
  await shoot(owner, name, options);
  await owner.evaluate(() => document.querySelector('slicc-app').show('guest-files'));
}

async function doubleClick(owner, selector) {
  await press(owner, selector);
  const at = await owner.evaluate(() => window.pressedAt);
  for (const type of ['mousePressed', 'mouseReleased'])
    await owner.send('Input.dispatchMouseEvent', { type, ...at, button: 'left', clickCount: 2 });
}

const views = (owner, path, text) =>
  owner.within(
    60000,
    (at, wanted) => window.words(window.guestFile(at)).includes(wanted),
    path,
    text
  );

async function open(owner, path, text = FILES[path]) {
  await press(owner, `li[data-path="${path}"] .open`);
  for (const line of text.split('\n').filter(Boolean)) await views(owner, path, line);
}

async function accept(owner, path, text) {
  await open(owner, path, text);
  await press(owner, '.foot [data-action="accept"]');
  await views(owner, path, 'Accepted. The file is now here');
  await gone(owner, path);
}

async function place(owner, folder) {
  const field = 'swc-text-field[data-action="place-into"]';
  await pressDeep(owner, field);
  await owner.evaluate((at) => window.deep(at, 'input').select(), field);
  await owner.insert(folder);
  await press(owner, '.place [data-action="place"]');
}

const placed = (owner, folder) =>
  owner.within(60000, (at) => !!window.deep(`.place[data-place="${at}"]`), folder);

const touch = (owner, path) =>
  owner.evaluate((at) => window.kernel(({ fs }) => fs.writeFile(at, '')), path);

const hasNone = async (page) =>
  assert.deepEqual(await page.evaluate(() => window.guestFilesHere()), {
    model: false,
    buttons: 0,
    entries: 0,
    panels: 0,
    named: false,
  });

async function controls({ device, follower, owner }) {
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

async function invites({ guest, owner }) {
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

async function guestMakes({ guest, owner }) {
  await guest.evaluate(() => {
    const { agent } = document.querySelector('slicc-chat').model;
    return agent.send(agent.active(), 'Make some files');
  });
  await decide(owner, await waitsFor(owner, 'guest-message'), 'once');
  await decide(owner, await waitsFor(owner, 'guest-tool'), 'once');
  await guest.within(120000, () => {
    const { agent } = document.querySelector('slicc-chat').model;
    return JSON.stringify(agent.messages(agent.active())).includes('Done making.');
  });
  await closeAnswered(owner);
  const user = await owner.evaluate(() =>
    window.kernel(async ({ fs }) =>
      (await fs.readdir('/home')).find((name) => name.startsWith('guest-'))
    )
  );
  assert.ok(user, 'the guest has no home folder');
  return `/home/${user}`;
}

async function shares(t, owner) {
  const dir = await mkdtemp(join(tmpdir(), 'guest-files-'));
  await writeFile(join(dir, 'theirs.txt'), 'from the host\n');
  const node = attach(
    CLI,
    ['--signal', 'stdio', '--name', 'ref-node', '--no-kernel', '--mount', `${dir}:proj`],
    { stdio: ['pipe', 'pipe', 'inherit'] }
  );
  t.after(() => node.kill());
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
  const mounted = await owner.evaluate(() =>
    document.querySelector('slicc-app').model.network.mountFolder('ref-node/proj')
  );
  assert.equal(mounted, SHARED);
  return dir;
}

test('the owner opens the files a guest made and accepts them into a folder, also a linked one, or discards them; what changed since it was opened isn’t accepted; the guest and a linked device, also one with full control, have no Guest files', {
  skip: !CLI,
  timeout: 40 * 60 * 1000,
}, async (t) => {
  const { guest, owner } = await startPair(t);
  await owner.evaluate(helpers);
  const cone = await owner.evaluate(
    (gift, folder, own) =>
      window.kernel(async (client) => {
        const script =
          'umask 022; mkdir "$2"; printf %s "$3" > "$2/draft.md"; umask 077; printf %s "$1" > /home/cone/gift.txt; chown -R cone:cone "$2" /home/cone/gift.txt; id -u cone';
        const made = await client.run(['bash', '-c', script, 'own', gift, folder, own], {
          cwd: '/',
        });
        if (made.status) throw new Error(made.stderr);
        return Number(made.stdout);
      }),
    GIFT,
    FOLDER,
    OWN
  );
  const kept = (files) =>
    Object.fromEntries(Object.entries(files).map(([path, text]) => [path, { text, uid: cone }]));

  await invites({ guest, owner });
  const home = await guestMakes({ guest, owner });
  await press(owner, '[data-surface="guest-files"]');
  await owner.within(
    60000,
    (count) => window.deep('slicc-guest-files')?.shadowRoot.textContent.includes(count),
    `${Object.keys(FILES).length} files waiting`
  );
  const listed = (how) => [
    ['steers', 'AGENTS.md', 'open'],
    ['steers', 'skills/tidy/SKILL.md', 'open'],
    ...['draft.md', 'ideas/plan.md', 'junk.md', 'later.md', 'list.md', 'notes.md'].map((path) => [
      'rest',
      path,
      how,
    ]),
  ];
  assert.deepEqual(await rows(owner), listed('open'));

  const { device, follower } = await watchOnly({ guest, owner });
  await follower.evaluate(helpers);
  await follower.within(5 * 60 * 1000, () =>
    (document.querySelector('slicc-app').model.guests?.list() ?? []).some((seat) => seat.connected)
  );
  const here = await owner.evaluate(() => window.guestFilesHere());
  assert.ok(here.model && here.buttons && here.panels && here.named, JSON.stringify(here));
  await guest.evaluate(helpers);
  await hasNone(guest);
  await hasNone(follower);
  await controls({ device, follower, owner });
  await hasNone(follower);

  await place(owner, '~/from-guests');
  await placed(owner, FOLDER);
  assert.deepEqual(await rows(owner), listed('accept'));
  await shot(owner, 'guest-files', { show: 'guest-files' });

  await open(owner, 'AGENTS.md');
  await shot(owner, 'guest-files-open');
  await accept(owner, 'AGENTS.md');
  await accept(owner, 'notes.md');
  const taken = {
    'AGENTS.md': FILES['AGENTS.md'],
    'draft.md': OWN,
    'notes.md': FILES['notes.md'],
  };
  assert.deepEqual(await tree(owner, FOLDER), kept(taken));

  await open(owner, 'junk.md');
  await press(owner, '.foot [data-action="discard"]');
  await views(owner, 'junk.md', 'You discarded this version.');
  await gone(owner, 'junk.md');
  assert.deepEqual(await tree(owner, FOLDER), kept(taken));

  await open(owner, 'later.md');
  await touch(owner, `${home}/.link`);
  await owner.within(
    30000,
    (path) =>
      window.kernel(async ({ fs }) => (await fs.lstat(path).catch(() => null))?.isSymbolicLink),
    `${home}/later.md`
  );
  await press(owner, '.foot [data-action="accept"]');
  await views(owner, 'later.md', CHANGED);
  await owner.within(60000, () => !!window.deep('li[data-path="later.md"][data-blocked="link"]'));
  await press(owner, 'li[data-path="later.md"] .open');
  await views(owner, 'later.md', 'It’s a link to another file or folder');
  assert.ok(
    await owner.evaluate(
      (gift) =>
        !window.words(document.body).includes(gift) &&
        !JSON.stringify(document.querySelector('slicc-app').model.guestFolders.list()).includes(
          gift
        ),
      GIFT
    ),
    'the panel shows the owner’s file'
  );
  assert.deepEqual(await tree(owner, FOLDER), kept(taken));

  await open(owner, 'draft.md');
  await views(owner, 'draft.md', OWN.trim());
  await touch(owner, `${home}/.change`);
  await owner.within(
    30000,
    (path, text) => window.kernel(async ({ fs }) => (await fs.readText(path)) === text),
    `${home}/draft.md`,
    SECOND
  );
  await doubleClick(owner, '.foot [data-action="accept"]');
  await views(owner, 'draft.md', CHANGED);
  await views(owner, 'draft.md', SECOND.trim());
  await enabled(owner, '.foot [data-action="accept"]');
  assert.deepEqual(await tree(owner, FOLDER), kept(taken));
  await accept(owner, 'draft.md', SECOND);
  taken['draft.md'] = SECOND;
  assert.deepEqual(await tree(owner, FOLDER), kept(taken));

  await press(owner, '[data-action="accept-all"]');
  await owner.until(() => window.deep('slicc-confirm')?.heading === 'Accept 2 files?');
  await press(owner, 'sp-alert-dialog [data-action]');
  for (const path of ['ideas/plan.md', 'list.md']) {
    await gone(owner, path);
    taken[path] = FILES[path];
  }
  assert.deepEqual(await rows(owner), [
    ['steers', 'skills/tidy/SKILL.md', 'open'],
    ['rest', 'later.md', 'link'],
  ]);
  assert.deepEqual(await tree(owner, FOLDER), kept(taken));

  const dir = await shares(t, owner);
  await press(owner, '[data-action="change-place"]');
  await place(owner, SHARED);
  await placed(owner, SHARED);
  await owner.within(60000, () => !!window.deep('li[data-path="list.md"] [data-action="accept"]'));
  await owner.until(() =>
    window.deep('slicc-guest-files', '[data-linked]')?.textContent.includes('linked from outside')
  );
  await writeFile(join(dir, 'LIST.md'), 'The owner’s list.\n');
  await owner.within(
    30000,
    (path) => window.kernel(async ({ fs }) => (await fs.readdir(path)).includes('LIST.md')),
    SHARED
  );
  await press(owner, 'li[data-path="list.md"] [data-action="accept"]');
  await owner.within(
    60000,
    (why) =>
      window
        .deep('li[data-path="list.md"][data-blocked="clash"] [data-error]')
        ?.textContent.includes(why),
    CLASH
  );
  assert.equal(await readFile(join(dir, 'LIST.md'), 'utf8'), 'The owner’s list.\n');
  assert.deepEqual((await readdir(dir)).sort(), ['LIST.md', 'theirs.txt']);

  await press(owner, 'li[data-path="notes.md"] [data-action="accept"]');
  await gone(owner, 'notes.md');
  assert.deepEqual(await readFile(join(dir, 'notes.md')), Buffer.from(FILES['notes.md']));
  assert.deepEqual((await readdir(dir)).sort(), ['LIST.md', 'notes.md', 'theirs.txt']);
  assert.equal(await readFile(join(dir, 'LIST.md'), 'utf8'), 'The owner’s list.\n');

  for (const page of [owner, guest, follower]) assert.deepEqual(page.errors, []);
});
