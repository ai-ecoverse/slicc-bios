import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import manifest from '../../package.json' with { type: 'json' };
import { boot, run, screen, vaultReady } from './bios.mjs';
import { launch } from './chrome.mjs';
import { realVault } from './real-vault.mjs';

const NAME = 'LAGOON_TOKEN';
const VALUE = 'synthetic-lagoon-value-00000000';
const PINNED = manifest.devDependencies['@ai-ecoverse/slicc-vault'];
const chrome = await launch({ vault: false, tools: false });
const SEVEN = new URL(chrome.url).origin;
const vault = await realVault(SEVEN, { version: PINNED });
const VALUE_PAGE = `${vault.origin}/value.html`;

after(async () => {
  await chrome.close();
  await vault.close();
});

async function waitFor(label, read, ok, ms = 30000) {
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

const secrets = (page) =>
  page.evaluate(() =>
    document
      .querySelector('slicc-app')
      .model.approvals.list()
      .filter((item) => item.kind === 'secret')
  );

const waiting = (page) =>
  page.evaluate(() =>
    (document.querySelector('slicc-app').model.vault.status()?.waiting ?? []).map((item) => item.id)
  );

const onScreen = (page) =>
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

function inValueFrame(page, t) {
  let world = null;
  const release = async () => {
    const was = world;
    world = null;
    if (was?.session)
      await chrome.cdp.send('Target.detachFromTarget', { sessionId: was.session }).catch(() => {});
  };
  t.after(release);
  return async (fn) => {
    const { frameTree } = await page.send('Page.getFrameTree');
    const local = [];
    const walk = (node) => {
      for (const child of node.childFrames ?? []) {
        if (child.frame.url === VALUE_PAGE) local.push(child.frame.id);
        walk(child);
      }
    };
    walk(frameTree);
    const { targetInfos } = await chrome.cdp.send('Target.getTargets');
    const remote = targetInfos
      .filter((info) => info.type === 'iframe' && info.url === VALUE_PAGE)
      .map((info) => info.targetId);
    const frames = local.length + remote.length;
    if (frames !== 1) return { frames };
    const key = local[0] ?? remote[0];
    try {
      if (world?.key !== key) {
        await release();
        const session = local.length
          ? null
          : (await chrome.cdp.send('Target.attachToTarget', { targetId: key, flatten: true }))
              .sessionId;
        const send = (method, params) =>
          session ? chrome.cdp.send(method, params, session) : page.send(method, params);
        world = { key, session, send };
        const frameId = local[0] ?? (await send('Page.getFrameTree')).frameTree.frame.id;
        const made = await send('Page.createIsolatedWorld', { frameId, worldName: 'bios-person' });
        world.context = made.executionContextId;
      }
      const { result, exceptionDetails } = await world.send('Runtime.evaluate', {
        contextId: world.context,
        expression: `(${fn})()`,
        returnByValue: true,
      });
      if (exceptionDetails)
        throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
      return { frames, process: world.session ? 'its own' : 'seven’s', ...result.value };
    } catch (error) {
      await release();
      return { frames, error: error.message };
    }
  };
}

function allowButton() {
  const buttons = [...document.querySelectorAll('button')];
  const allow = buttons.find((button) => button.textContent.trim() === 'Allow');
  const seen = {
    href: location.href,
    embedder: location.ancestorOrigins?.[0] ?? null,
    text: [...document.querySelectorAll('p')].map((p) => p.textContent),
    buttons: buttons.map((button) => [button.textContent.trim(), button.disabled]),
    fields: document.querySelectorAll('input, textarea').length,
  };
  if (!allow) return seen;
  const rect = allow.getBoundingClientRect();
  const x = rect.x + rect.width / 2;
  const y = rect.y + rect.height / 2;
  const hit = document.elementFromPoint(x, y)?.closest('button') === allow;
  return { ...seen, armed: !allow.disabled, x, y, hit };
}

function placed(id, inner) {
  const find = (root) => {
    for (const element of root.querySelectorAll('*')) {
      if (element.localName === 'slicc-vault-value' && element.request === id) return element;
      const found = element.shadowRoot && find(element.shadowRoot);
      if (found) return found;
    }
    return null;
  };
  const frame = find(document)?.shadowRoot?.querySelector('iframe[data-vault="value"]');
  if (!frame) return { frame: false };
  let inert = false;
  for (let node = frame; node; node = node.parentNode ?? node.host) {
    if (node.nodeType === 1 && node.inert) inert = true;
  }
  const rect = frame.getBoundingClientRect();
  const style = getComputedStyle(frame);
  const x = rect.x + frame.clientLeft + Number.parseFloat(style.paddingLeft) + inner.x;
  const y = rect.y + frame.clientTop + Number.parseFloat(style.paddingTop) + inner.y;
  let at = document.elementFromPoint(x, y);
  while (at?.shadowRoot) {
    const deeper = at.shadowRoot.elementFromPoint(x, y);
    if (!deeper || deeper === at) break;
    at = deeper;
  }
  return {
    frame: true,
    src: frame.src,
    inert,
    x,
    y,
    width: frame.clientWidth,
    height: frame.clientHeight,
    hit: at === frame,
    over: at
      ? `${at.localName}${at.dataset?.vault ? `[data-vault=${at.dataset.vault}]` : ''}`
      : null,
  };
}

test('a person’s Allow in the pinned vault’s own frame answers the terminal’s pending reveal ask: the program exits 0, and that request, its dialog and its frame go', async (t) => {
  const page = await chrome.page(t);
  t.after(() => t.diagnostic(JSON.stringify(vault.evidence())));
  await page.init(
    `() => { if (location.origin === ${JSON.stringify(SEVEN)}) localStorage.setItem('slicc-os.vault-origin', ${JSON.stringify(vault.origin)}); }`
  );
  await boot(page);
  await vaultReady(page);
  await page.evaluate(
    async ({ name, value }) => {
      const was = globalThis.sliccValueEntry;
      globalThis.sliccValueEntry = false;
      const sealing = document.querySelector('slicc-app').model.vault.put(name, value);
      globalThis.sliccValueEntry = was;
      await sealing;
    },
    { name: NAME, value: VALUE }
  );
  await page.evaluate(() => {
    globalThis.seen = [];
    globalThis.ended = [];
    globalThis.valueEvents = [];
    const { approvals } = document.querySelector('slicc-app').model;
    const note = (list) => {
      for (const item of list) {
        if (item.kind === 'secret' && !globalThis.seen.includes(item.id))
          globalThis.seen.push(item.id);
      }
    };
    note(approvals.list());
    approvals.on('approvals', note);
    approvals.on('ended', (event) => globalThis.ended.push(event));
    document.addEventListener('vault-value', (event) =>
      globalThis.valueEvents.push({ ...event.detail })
    );
  });
  const exited = /ALLOWED-\d+\./;

  await run(page, `clear; sealed ask ${NAME} --reveal > /dev/null; echo "ALLOWED-$?."`);
  const [own] = await waitFor(
    'one secret approval listed for the terminal’s ask',
    () => secrets(page),
    (list) => list.length === 1
  );
  assert.deepEqual(
    [
      own.name,
      own.mode,
      own.reveal,
      own.requester.kind,
      own.requester.where,
      own.process.exe,
      own.process.argv.slice(1),
    ],
    [NAME, 'reveal', true, 'user', 'a terminal', '/usr/bin/sealed', ['ask', NAME, '--reveal']]
  );
  assert.deepEqual(await waiting(page), [own.id]);
  await waitFor(
    `spectrum’s dialog for ${own.id} with the vault’s frame in it`,
    () => onScreen(page),
    (state) =>
      state.frames.includes(own.id) &&
      state.dialogs.some(
        (dialog) => dialog.approval === own.id && !dialog.gone && dialog.open !== false
      )
  );

  const inFrame = inValueFrame(page, t);
  let last = null;
  const ready = await waitFor(
    `the vault’s own Allow for ${own.id} armed, uncovered and at rest in spectrum’s dialog`,
    async () => {
      const inner = await inFrame(allowButton);
      const outer =
        typeof inner.x === 'number'
          ? await page.evaluate(placed, own.id, { x: inner.x, y: inner.y })
          : null;
      const at = outer?.frame ? [outer.x, outer.y, outer.width, outer.height].join() : null;
      const still = at !== null && at === last;
      last = at;
      return { inner, outer, still };
    },
    ({ inner, outer, still }) =>
      inner.frames === 1 &&
      inner.armed === true &&
      inner.hit === true &&
      outer?.frame === true &&
      !outer.inert &&
      outer.hit === true &&
      still,
    60000
  );
  t.diagnostic(`the vault’s frame ran in ${ready.inner.process} process`);
  assert.equal(ready.inner.href, VALUE_PAGE);
  assert.equal(ready.inner.embedder, SEVEN);
  assert.deepEqual(ready.inner.text, [`/usr/bin/sealed gets the plaintext of ${NAME}`]);
  assert.deepEqual(ready.inner.buttons, [['Allow', false]]);
  assert.equal(ready.inner.fields, 0);
  assert.equal(ready.outer.src, VALUE_PAGE);
  assert.deepEqual(await secrets(page), [own]);
  assert.deepEqual(await page.evaluate(() => globalThis.seen), [own.id]);
  assert.deepEqual(await page.evaluate(() => globalThis.ended), []);
  assert.deepEqual(await page.evaluate(() => globalThis.valueEvents), []);
  assert.doesNotMatch(await screen(page), exited);

  const { x, y } = ready.outer;
  await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none' });
  for (const type of ['mousePressed', 'mouseReleased'])
    await page.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 });

  const answered = await waitFor(
    `the program’s exit after the press on ${own.id}’s Allow`,
    async () => ({
      exit: (await screen(page)).match(exited)?.[0] ?? null,
      events: await page.evaluate(() => globalThis.valueEvents),
      listed: (await secrets(page)).map((item) => item.id),
      frame: await inFrame(allowButton),
    }),
    (state) => state.exit !== null
  );
  assert.equal(answered.exit, 'ALLOWED-0.');
  await waitFor(
    `${own.id} gone from the approvals and the vault’s waiting list, with no dialog or frame left for it`,
    async () => ({
      ...(await onScreen(page)),
      listed: (await secrets(page)).map((item) => item.id),
      waiting: await waiting(page),
    }),
    (state) =>
      !state.listed.includes(own.id) &&
      !state.waiting.includes(own.id) &&
      !state.frames.includes(own.id) &&
      !state.dialogs.some((dialog) => dialog.approval === own.id)
  );
  assert.deepEqual(await page.evaluate(() => globalThis.valueEvents), [
    { event: 'done', request: own.id, state: 'allowed' },
  ]);
  assert.deepEqual(await secrets(page), []);
  assert.deepEqual(await waiting(page), []);
  assert.deepEqual(await page.evaluate(() => globalThis.seen), [own.id]);
  assert.deepEqual(await page.evaluate(() => globalThis.ended), []);
  const served = vault.evidence();
  assert.equal(served.version, PINNED);
  assert.ok(
    served.requests.some((request) => request.path === '/value.html' && request.status === 200)
  );
  assert.equal((await screen(page)).includes(VALUE), false);
  assert.ok(!page.console.some((line) => line.includes(VALUE)));
  assert.deepEqual(page.errors, []);
});
