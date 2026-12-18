import { readFileSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';

export const installable = Object.entries(
  JSON.parse(readFileSync(new URL('../../src/packages/package-lock.json', import.meta.url), 'utf8'))
    .packages
).filter(
  ([path, entry]) => path && entry.resolved && !entry.os && !entry.cpu && !entry.optional
).length;

export const roundOne = Object.values(
  JSON.parse(readFileSync(new URL('../../src/packages/tools.json', import.meta.url), 'utf8'))
)
  .filter((entry) => entry.first)
  .map((entry) => `tools:${entry.id}`);

export const steps = ['opfs', 'installer', 'packages', 'seed', 'intercept', 'navigate'];
export const booted = steps.flatMap((step) => [`${step}:active`, `${step}:done`]);

export async function watch(page) {
  const events = [];
  await page.expose('bios', (event) => events.push(event));
  await page.init(() => {
    const observer = new MutationObserver((records) => {
      for (const { type, target } of records) {
        if (type === 'attributes' || target.localName === 'output') {
          const item = target.closest('[data-step]');
          if (!item) continue;
          const { step, state } = item.dataset;
          const text = item.querySelector('output').value;
          window.bios(JSON.stringify({ type, step, state, text }));
        }
      }
    });
    observer.observe(document, { subtree: true, childList: true, attributeFilter: ['data-state'] });
    addEventListener('pagereveal', ({ viewTransition }) => {
      const rules = [...document.styleSheets].flatMap((sheet) => [...sheet.cssRules]);
      const optIn = rules.some((rule) => rule.navigation === 'auto');
      const transition = Boolean(viewTransition);
      window.bios(JSON.stringify({ type: 'reveal', path: location.pathname, optIn, transition }));
    });
  });
  return {
    states: () => events.filter((e) => e.type === 'attributes').map((e) => `${e.step}:${e.state}`),
    texts: (step) =>
      events.filter((e) => e.type === 'childList' && e.step === step).map((e) => e.text),
    reveals: () =>
      events.filter((e) => e.type === 'reveal').map((e) => `${e.path}:${e.optIn}:${e.transition}`),
  };
}

export async function boot(page, prompts = [prompt], options = {}) {
  await page.goto('/');
  await ready(page, prompts, options);
}

export const prompt = 'slicc:/home# ';

export const BOOT_STALL = 3 * 60 * 1000;

function bootProbe() {
  return {
    page: location.pathname,
    steps: [...document.querySelectorAll('[data-step]')].map((item) => ({
      step: item.dataset.step,
      state: item.dataset.state ?? 'pending',
      text: item.querySelector('output')?.value ?? '',
    })),
  };
}

export async function handedOff(page, { stall = BOOT_STALL, log = console.log } = {}) {
  const start = Date.now();
  let states = new Map();
  let moved = start;
  let probe = null;
  for (;;) {
    probe = (await page.evaluate(bootProbe).catch(() => null)) ?? probe;
    const now = Date.now();
    const at = `boot after ${Math.round((now - start) / 1000)} s`;
    if (probe?.page === '/os/') {
      log(`${at}: on /os/`);
      return;
    }
    const steps = probe?.steps ?? [];
    const changed = steps.filter(({ step, state }) => states.get(step) !== state);
    if (changed.length) {
      moved = now;
      states = new Map(steps.map(({ step, state }) => [step, state]));
      const news = changed.filter(({ state }) => state !== 'pending');
      if (news.length)
        log(`${at}: ${news.map(({ step, state }) => `${step} ${state}`).join(', ')}`);
    }
    const failed = steps.find(({ state }) => state === 'failed');
    if (failed) throw new Error(`${at}: the boot failed at ${failed.step}: ${failed.text}`);
    if (now - moved >= stall) {
      const active = steps.find(({ state }) => state === 'active');
      const where = probe ? `on ${probe.page}` : 'and the page never answered';
      const says = active ? `, ${active.step} says ${active.text}` : '';
      throw new Error(
        `${at}: no boot step moved for ${Math.round(stall / 1000)} s ${where}${says}`
      );
    }
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
}

export async function ready(page, prompts = [prompt], { tools = true } = {}) {
  await page.until(
    () =>
      location.pathname === '/os/' &&
      !!document
        .querySelector('slicc-app')
        ?.dock?.api.panels.some((panel) => panel.id.startsWith('terminal:'))
  );
  await page.evaluate(() => {
    const { dock } = document.querySelector('slicc-app');
    const id = dock.api.panels
      .map((panel) => panel.id)
      .findLast((id) => id.startsWith('terminal:'));
    dock.api.getPanel(id)?.api.setActive();
  });
  await page.until((prompts) => {
    const text = document.querySelector('slicc-app')?.dock?.content(
      document
        .querySelector('slicc-app')
        .dock.api.panels.map((panel) => panel.id)
        .findLast((id) => id.startsWith('terminal:'))
    )?.screen?.textContent;
    return !!text && prompts.some((wanted) => text.includes(wanted));
  }, prompts);
  if (!tools) return;
  const first = tools === 'first';
  await (first ? roundOneSettled(page) : toolsSettled(page));
  const left = await page.evaluate(
    (ids) =>
      (document.querySelector('slicc-app')?.model?.updates?.packages?.() ?? [])
        .filter(
          (row) =>
            (ids ? ids.includes(row.id) : row.id.startsWith('tools:')) && row.state !== 'installed'
        )
        .map((row) => {
          const why = row.log?.trim().split('\n').at(-1);
          return `${row.id} ${row.state}${row.error ? ` (${row.error})` : ''}${why ? `: ${why.slice(0, 160)}` : ''}`;
        }),
    first ? roundOne : null
  );
  if (left.length)
    console.log(`seven's ${first ? 'first ' : ''}tools settled with ${left.join(', ')}`);
}

export const BOOT_PROBE = 5000;
const STEP_STATES = ['pending', 'active', 'done', 'failed', 'absent'];
const DOCUMENT_STATES = ['loading', 'interactive', 'complete'];

export function bootStage(names) {
  try {
    const loaded = document.readyState;
    if (location.href === 'about:blank') return { at: 'blank', loaded };
    if (location.pathname === '/' && document.querySelector('[data-step]')) {
      const states = names.map((name) => {
        const item = document.querySelector(`[data-step="${name}"]`);
        return item ? (item.dataset.state ?? 'pending') : 'absent';
      });
      return { at: 'bios', loaded, steps: states };
    }
    if (location.pathname !== '/os/') return { at: 'other', loaded };
    const app = document.querySelector('slicc-app');
    const panels = app?.dock?.api?.panels;
    const list = Array.isArray(panels) ? panels : null;
    return {
      at: 'os',
      loaded,
      defined: Boolean(customElements.get('slicc-app')),
      app: Boolean(app),
      dock: Boolean(app?.dock),
      panels: list ? list.length : null,
      terminals: list
        ? list.filter((panel) => typeof panel?.id === 'string' && panel.id.startsWith('terminal:'))
            .length
        : null,
      refused: Boolean(document.querySelector('[data-refused]')),
    };
  } catch {
    return { at: 'unreadable' };
  }
}

const known = (value, list) => (list.includes(value) ? value : 'unknown');
const counted = (value, noun) =>
  Number.isSafeInteger(value) && value >= 0
    ? `${value} ${noun}${value === 1 ? '' : 's'}`
    : `${noun}s unknown`;

export function describeStage(seen) {
  if (!seen) return 'unknown, the page did not answer the probe';
  const loaded = `document ${known(seen.loaded, DOCUMENT_STATES)}`;
  if (seen.at === 'blank') return `about:blank, ${loaded}`;
  if (seen.at === 'other') return `another page, ${loaded}`;
  if (seen.at === 'bios') {
    const states = Array.isArray(seen.steps) ? seen.steps : [];
    return `the BIOS page, ${loaded}, ${steps.map((step, i) => `${step} ${known(states[i], STEP_STATES)}`).join(', ')}`;
  }
  if (seen.at !== 'os') return 'unknown, the probe could not read the page';
  return [
    `/os/, ${loaded}`,
    `slicc-app ${seen.defined === true ? 'defined' : 'not defined'} and ${seen.app === true ? 'present' : 'absent'}`,
    seen.dock === true ? 'a dock' : 'no dock',
    counted(seen.panels, 'panel'),
    counted(seen.terminals, 'terminal panel'),
    ...(seen.refused === true ? ['showing SLICC couldn’t start'] : []),
  ].join(', ');
}

export async function booting(pages, who, phase, wait, ms = BOOT_PROBE) {
  try {
    return await wait();
  } catch (error) {
    const seen = await Promise.all(
      Object.entries(pages).map(async ([role, page]) => {
        const stage = await page.within(ms, bootStage, steps).catch(() => null);
        return `${role}${role === who ? ' (booting)' : ''}: ${describeStage(stage)}`;
      })
    );
    throw new Error(
      `${who} ${phase} failed: ${error.message}\nafter it, one probe of up to ${ms / 1000} s per page saw:\n${seen.join('\n')}`,
      { cause: error }
    );
  }
}

export async function roundOneSettled(page, ms = 10 * 60 * 1000) {
  try {
    await page.within(
      ms,
      (ids) => {
        const at = document.documentElement.dataset.tools;
        if (at && at !== 'installing') return true;
        const rows = document.querySelector('slicc-app')?.model?.updates?.packages?.() ?? [];
        return ids.every((id) => {
          const row = rows.find((one) => one.id === id);
          return row && (row.state === 'failed' || (row.version && row.state !== 'installing'));
        });
      },
      roundOne
    );
  } catch (error) {
    const seen = await page
      .evaluate(
        (ids) => ({
          tools: document.documentElement.dataset.tools ?? 'unset',
          rows: (document.querySelector('slicc-app')?.model?.updates?.packages?.() ?? [])
            .filter((row) => ids.includes(row.id))
            .map((row) => `${row.id} ${row.state} ${row.version ?? 'none'}`),
        }),
        roundOne
      )
      .catch((failed) => ({ tools: `unreadable (${failed.message})`, rows: [] }));
    throw new Error(
      `seven's first tools didn't settle in ${ms} ms: data-tools is ${seen.tools}; ${seen.rows.join(', ') || 'no first-round rows'}`,
      { cause: error }
    );
  }
}

export async function toolsSettled(page, ms = 10 * 60 * 1000) {
  try {
    await page.within(ms, () => {
      const at = document.documentElement.dataset.tools;
      return !!at && at !== 'installing';
    });
  } catch (error) {
    const seen = await page
      .evaluate(async () => ({
        tools: document.documentElement.dataset.tools ?? 'unset',
        rows: (document.querySelector('slicc-app')?.model?.updates?.packages?.() ?? [])
          .filter((row) => row.id.startsWith('tools:'))
          .map((row) => `${row.id} ${row.state}${row.error ? ` (${row.error})` : ''}`),
        locks: ((await navigator.locks.query()).held ?? []).map((lock) => lock.name),
      }))
      .catch((failed) => ({ tools: `unreadable (${failed.message})`, rows: [], locks: [] }));
    throw new Error(
      `seven's tools didn't settle in ${ms} ms: data-tools is ${seen.tools}; held locks ${seen.locks.join(', ') || 'none'}; ${seen.rows.join(', ') || 'no tool rows'}`,
      { cause: error }
    );
  }
}

export async function rowSettled(page, id, ms = 10 * 60 * 1000) {
  await page
    .within(
      ms,
      (id) => {
        const row = document
          .querySelector('slicc-app')
          ?.model?.updates?.list?.()
          .find((item) => item.id === id);
        window.sliccRowSeen = row?.state ?? 'absent';
        return row && !/queued|starting|checking|downloading|linking/.test(row.state);
      },
      id
    )
    .catch(async (error) => {
      const seen = await page.evaluate(() => window.sliccRowSeen).catch(() => 'unknown');
      throw new Error(`the ${id} row didn't settle, last ${seen}: ${error.message}`);
    });
}

export async function settled(page, ms = 120000) {
  await page.within(ms, () => {
    const app = document.querySelector('slicc-app');
    return app?.model?.updates?.ready?.() && !app.dock.api.getPanel('updates')?.params?.boot;
  });
  await new Promise((resolve) => setTimeout(resolve, 500));
}

function showing(needle) {
  const { dock } = document.querySelector('slicc-app');
  return dock
    .content(dock.api.panels.map((panel) => panel.id).findLast((id) => id.startsWith('terminal:')))
    .screen.textContent.includes(needle);
}

async function front(page) {
  if (await page.evaluate(() => document.visibilityState === 'hidden')) {
    await page.send('Page.bringToFront');
  }
}

export async function screen(page) {
  await front(page);
  return page.evaluate(() => {
    const { dock } = document.querySelector('slicc-app');
    return dock.content(
      dock.api.panels.map((panel) => panel.id).findLast((id) => id.startsWith('terminal:'))
    ).screen.textContent;
  });
}

export async function text(page) {
  await front(page);
  return page.evaluate(() => {
    const { dock } = document.querySelector('slicc-app');
    return dock
      .content(
        dock.api.panels.map((panel) => panel.id).findLast((id) => id.startsWith('terminal:'))
      )
      .screen.readText();
  });
}

const SLICE = 2000;
const SHOWS = 120000;

export async function shows(page, text, ms = SHOWS) {
  const deadline = Date.now() + ms;
  for (;;) {
    await front(page);
    const left = deadline - Date.now();
    try {
      await page.within(Math.max(1, Math.min(SLICE, left)), showing, text);
      return;
    } catch (error) {
      if (error.fatal || Date.now() >= deadline) {
        throw new Error(`${text} never showed in ${ms} ms: ${error.message}`);
      }
    }
  }
}

export async function run(page, command) {
  await page.evaluate(() => {
    const app = document.querySelector('slicc-app');
    const { dock } = app;
    const id = dock.api.panels
      .map((panel) => panel.id)
      .findLast((id) => id.startsWith('terminal:'));
    dock.api.getPanel(id)?.api.setActive();
    dock
      .content(
        dock.api.panels.map((panel) => panel.id).findLast((id) => id.startsWith('terminal:'))
      )
      .screen.focus();
  });
  await page.insert(command);
  await page.enter();
}

export async function pressDeep(page, selector, ms = 60000) {
  const still = (selector) => {
    const walk = (root) => {
      const found = root.querySelector(selector);
      if (found) return found;
      for (const element of root.querySelectorAll('*')) {
        const inner = element.shadowRoot && walk(element.shadowRoot);
        if (inner) return inner;
      }
      return null;
    };
    const button = walk(document);
    const box = button?.getBoundingClientRect();
    let owner = button;
    while (owner && typeof owner.arming !== 'number')
      owner = owner.parentElement ?? owner.getRootNode()?.host;
    const arming = owner?.arming ?? 500;
    const dialog = button?.closest('dialog');
    const buttons = dialog ? [...dialog.querySelectorAll('[slot=button]')] : button ? [button] : [];
    const layout = JSON.stringify([
      dialog?.dataset.approval,
      dialog?.dataset.gone,
      buttons.map((each) => {
        const { left, top, width, height } = each.getBoundingClientRect();
        return [
          each.dataset.action,
          each.textContent,
          each.hasAttribute('disabled'),
          each.hasAttribute('pending'),
          ...[left, top, width, height].map(Math.round),
        ];
      }),
    ]);
    const x = box ? box.x + box.width / 2 : 0;
    const y = box ? box.y + box.height / 2 : 0;
    let hit = box?.width > 0 ? document.elementFromPoint(x, y) : null;
    while (hit?.shadowRoot) {
      const inner = hit.shadowRoot.elementFromPoint(x, y);
      if (!inner || inner === hit) break;
      hit = inner;
    }
    const inside = (outer, node) => {
      for (let at = node; at; at = at.parentNode ?? at.host) if (at === outer) return true;
      return false;
    };
    const on = !!hit && (inside(button, hit) || inside(hit, button));
    const now = performance.now();
    const seen = window.pressDeepSeen;
    const since = seen?.layout === layout && seen.on === on ? seen.since : now;
    const stable = now - since;
    window.pressDeepSeen = {
      found: !!button,
      hit: hit?.localName ?? null,
      on,
      arming,
      stable: Math.round(stable),
      layout,
      since,
    };
    return box?.width > 0 && on && stable >= arming + 100 && { x, y };
  };
  await page.evaluate(() => {
    window.pressDeepSeen = null;
  });
  let at;
  try {
    at = await page.within(ms, still, selector);
  } catch (error) {
    if (error.fatal) throw error;
    const seen = await page.evaluate(() => window.pressDeepSeen);
    throw new Error(
      `${selector} never stayed under the pointer with its dialog's buttons still for the arming time in ${ms} ms, last saw ${JSON.stringify(seen)}: ${error.message}`
    );
  }
  for (const type of ['mousePressed', 'mouseReleased'])
    await page.send('Input.dispatchMouseEvent', { type, ...at, button: 'left', clickCount: 1 });
}

export async function opfs(page) {
  return page.evaluate(async () => {
    const paths = [];
    const walk = async (dir, prefix) => {
      try {
        for await (const [name, handle] of dir.entries()) {
          if (handle.kind === 'directory') await walk(handle, `${prefix}${name}/`);
          else paths.push(`${prefix}${name}`);
        }
      } catch (error) {
        if (error.name !== 'NotFoundError' || !prefix) throw error;
      }
    };
    await walk(await navigator.storage.getDirectory(), '');
    return paths.sort();
  });
}

export async function eventually(check) {
  const deadline = Date.now() + 5000;
  for (;;) {
    try {
      return check();
    } catch (error) {
      if (Date.now() > deadline) throw error;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  }
}

export async function shots(page, name, panel, shown) {
  for (const [color, width, screen] of [
    ['light', 1280, 'desktop'],
    ['dark', 1280, 'desktop'],
    ['light', 420, 'phone'],
  ]) {
    await page.evaluate((wanted) => {
      const app = document.querySelector('slicc-app');
      if (app.color !== wanted) app.toggleColor();
    }, color);
    await page.send('Emulation.setDeviceMetricsOverride', {
      width,
      height: 800,
      deviceScaleFactor: 1,
      mobile: false,
    });
    await page.until(
      ([wanted, on]) => {
        const app = document.querySelector('slicc-app');
        return app.color === wanted && app.screen === on;
      },
      [color, screen]
    );
    await page.evaluate((id) => document.querySelector('slicc-app').show(id), panel);
    await page.until(shown);
    await page.screenshot(new URL(`${name}-${color}-${width}.png`, page.dir));
  }
  await page.send('Emulation.clearDeviceMetricsOverride');
  await page.until(() => document.querySelector('slicc-app').screen === 'desktop');
  await page.evaluate((id) => document.querySelector('slicc-app').show(id), panel);
}

export async function ui(page) {
  await page.init(() => {
    const app = () => document.querySelector('slicc-app');
    const view = (path) => app().dock.content(`file:${path}`);
    window.ui = {
      app,
      view,
      tree: () => app().dock.content('files').shadowRoot.querySelector('slicc-file-tree'),
      code: (path) =>
        view(path)
          ?.shadowRoot.querySelector('slicc-code-view')
          ?.shadowRoot.querySelector('diffs-container')?.shadowRoot.textContent ?? '',
      button: (path, text) =>
        [...view(path).shadowRoot.querySelectorAll('*')].findLast(
          (element) => element.textContent.trim() === text
        ),
    };
  });
}

export async function trust(page, files) {
  await page.evaluate(async (files) => {
    const root = await navigator.storage.getDirectory();
    const records = [];
    for (const [path, text] of Object.entries(files)) {
      const parts = path.split('/');
      const name = parts.pop();
      let dir = root;
      for (const part of parts) dir = await dir.getDirectoryHandle(part, { create: true });
      const writable = await (await dir.getFileHandle(name, { create: true })).createWritable();
      await writable.write(text);
      await writable.close();
      const bytes = new TextEncoder().encode(text);
      const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
      const sha256 = Array.from(digest, (byte) => byte.toString(16).padStart(2, '0')).join('');
      records.push({ path: `/${path}`, size: bytes.byteLength, sha256, source: `test:/${path}` });
    }
    const db = await new Promise((resolve, reject) => {
      const request = indexedDB.open('slicc-bios-integrity');
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const transaction = db.transaction('files', 'readwrite');
    for (const record of records) transaction.objectStore('files').put(record);
    await new Promise((resolve, reject) => {
      transaction.oncomplete = resolve;
      transaction.onerror = () => reject(transaction.error);
    });
    db.close();
  }, files);
}

export const AGENT_BUDGET = 25 * 60 * 1000;
export const AGENT_STALL = 5 * 60 * 1000;
export const AGENT_RESTART = 5 * 60 * 1000;
const HEARTBEAT = 60 * 1000;

function agentProbe() {
  const app = document.querySelector('slicc-app');
  const model = app?.model ?? {};
  const row = model.updates?.list?.().find((item) => item.id === 'agent') ?? null;
  const progress = row?.progress;
  const accounts = model.settings?.accounts?.();
  return {
    page: location.pathname,
    ready: Boolean(model.updates?.ready?.()),
    attached: Array.isArray(accounts) && accounts.length > 0,
    state: row?.state ?? null,
    progress: progress ? `${progress.phase} ${progress.done} of ${progress.total}` : null,
    version: row?.to ?? row?.from ?? null,
    error: row?.error ?? null,
    log: (row?.log ?? '').trim().split('\n').slice(-6),
    notes: (row?.log ?? '')
      .split('\n')
      .filter((line) =>
        /WARN|ERR_|retr(y|ies)|timed? ?out|ECONN|ETIMEDOUT|EAI_AGAIN|socket/i.test(line)
      ),
    accounts: accounts?.map((account) => `${account.id} ${account.status}`) ?? null,
    notices: (model.notices?.list?.() ?? []).map((notice) => `${notice.title}: ${notice.body}`),
    vault: model.vault?.availability?.() ?? null,
    tab: model.tabs?.state?.() ?? null,
    rows: (model.updates?.list?.() ?? []).map((item) => `${item.id} ${item.state}`),
  };
}

const probeAgent = (page) =>
  page.evaluate(agentProbe).catch((error) => ({ unreachable: error.message }));

function describe(probe, page) {
  if (probe.unreachable) return `the page did not answer: ${probe.unreachable}`;
  return [
    `page ${probe.page}, agent ${probe.state ?? 'no row'}${probe.progress ? ` (${probe.progress})` : ''}${probe.version ? ` ${probe.version}` : ''}, updates ready ${probe.ready}, agent model ${probe.attached ? 'attached' : 'not attached'}`,
    `updates: ${probe.rows.join(', ')}`,
    `vault ${probe.vault}, tab ${JSON.stringify(probe.tab)}`,
    `accounts: ${probe.accounts ? probe.accounts.join(', ') || 'none' : 'not listed'}`,
    ...(probe.error ? [`error: ${probe.error}`] : []),
    ...(probe.log.length ? ['install log:', ...probe.log.map((line) => `  ${line}`)] : []),
    ...(probe.notices.length ? ['notices:', ...probe.notices.map((line) => `  ${line}`)] : []),
    ...(page.errors.length ? ['page errors:', ...page.errors.map((line) => `  ${line}`)] : []),
    ...(page.console?.length
      ? ['console:', ...page.console.slice(-15).map((line) => `  ${line}`)]
      : []),
  ].join('\n');
}

function agentLog() {
  const model = document.querySelector('slicc-app')?.model ?? {};
  return model.updates?.list?.().find((item) => item.id === 'agent')?.log ?? '';
}

async function keepFailedInstall(page, label, message) {
  if (!page.dir) return;
  const log = await page.evaluate(agentLog).catch((error) => `no install log: ${error.message}`);
  await writeFile(
    new URL(`${label.replace(/[^\w-]+/g, '-')}-failed.log`, page.dir),
    `${message}\ninstall log:\n${log}\n`
  ).catch(() => {});
}

export async function agentState(page) {
  return describe(await probeAgent(page), page);
}

const GAP = 30 * 1000;

function resourceTimes() {
  return {
    timeOrigin: performance.timeOrigin,
    entries: performance
      .getEntriesByType('resource')
      .filter((entry) => !entry.name.startsWith(location.origin))
      .map((entry) => ({
        name: entry.name,
        initiator: entry.initiatorType,
        protocol: entry.nextHopProtocol,
        startTime: Math.round(entry.startTime),
        requestStart: Math.round(entry.requestStart),
        responseStart: Math.round(entry.responseStart),
        responseEnd: Math.round(entry.responseEnd),
        size: entry.transferSize,
      })),
  };
}

function networkSetting() {
  const model = document.querySelector('slicc-app')?.model ?? {};
  const status = model.network?.status?.() ?? {};
  return {
    transport: document.documentElement.dataset.transport ?? null,
    route: status.route ?? null,
    health: status.health ?? null,
    exit: status.exit ?? null,
    versions: Object.fromEntries(
      (model.updates?.list?.() ?? []).map((item) => [item.id, item.to ?? item.from ?? null])
    ),
    userAgent: navigator.userAgent,
  };
}

function installTrace(page, label, log) {
  if (!page.trace) return null;
  const started = Date.now();
  const steps = [];
  const notes = new Set();
  const gaps = [];
  let dumped = false;
  const since = (at) => (at ? Math.round((at - started) / 100) / 10 : null);
  const row = (request) => ({
    url: request.url,
    method: request.method,
    type: request.type,
    cached: request.cached,
    protocol: request.protocol ?? null,
    status: request.status ?? null,
    bytes: request.bytes ?? null,
    error: request.error ?? null,
    sent: since(request.sent),
    paused: since(request.paused),
    headers: since(request.headers),
    finished: since(request.finished),
    failed: since(request.failed),
  });
  const open = () =>
    page.trace.requests().filter((request) => !request.finished && !request.failed);
  return {
    step: (line) => steps.push({ at: since(Date.now()), line }),
    note: (lines) => {
      for (const line of lines ?? []) notes.add(line.trim());
    },
    moved: () => {
      dumped = false;
    },
    async gap(quiet) {
      if (dumped) return;
      dumped = true;
      const timing = await page
        .evaluate(resourceTimes)
        .catch((error) => ({ error: error.message }));
      const flying = open().sort((a, b) => a.sent - b.sent);
      gaps.push({ at: since(Date.now()), quiet, inFlight: flying.map(row), timing });
      const oldest = flying[0];
      log(
        `${label} trace: no progress for ${quiet} s, ${flying.length} requests in flight${oldest ? `, the oldest ${oldest.url} for ${Math.round((Date.now() - oldest.sent) / 1000)} s${oldest.paused ? '' : ', not yet handed to the harness'}` : ''}`
      );
    },
    async save(outcome) {
      const requests = page.trace.requests();
      const [browser, setting, timing] = await Promise.all([
        page.trace.browser().catch((error) => ({ error: error.message })),
        page.evaluate(networkSetting).catch((error) => ({ error: error.message })),
        page.evaluate(resourceTimes).catch((error) => ({ error: error.message })),
      ]);
      const name = `${label.replace(/[^a-z0-9]+/gi, '-').toLowerCase()}-install-trace.json`;
      const file = new URL(name, page.dir);
      await writeFile(
        file,
        `${JSON.stringify(
          {
            label,
            outcome,
            started: new Date(started).toISOString(),
            browser,
            setting,
            steps,
            notes: [...notes],
            gaps,
            requests: requests.map(row),
            timing,
          },
          null,
          2
        )}\n`
      );
      const done = requests.filter((request) => request.finished);
      const slowest = done.sort((a, b) => b.finished - b.sent - (a.finished - a.sent))[0];
      log(
        `${label} trace: ${requests.length} requests, ${open().length} never finished, ${gaps.length} quiet spells over ${GAP / 1000} s${slowest ? `, slowest ${slowest.url} ${slowest.finished - slowest.sent} ms` : ''}, transport ${setting?.transport ?? '?'}, in ${file.pathname}`
      );
    },
  };
}

function phases(label, first, start, now) {
  const at = (state) => first[state] ?? null;
  const span = (from, to) => (from && to ? `${Math.round((to - from) / 100) / 10} s` : 'unseen');
  const link = at('linking');
  const begun = at('starting');
  return `${label} phases: download ${span(at('downloading'), link ?? begun)}, link ${span(link, begun)}, start ${span(begun, now)}, ${Math.round((now - start) / 1000)} s in all`;
}

export async function agentUp(
  page,
  { budget = AGENT_BUDGET, stall = AGENT_STALL, label = 'agent', log = console.log } = {}
) {
  const start = Date.now();
  const trace = installTrace(page, label, log);
  let seen = null;
  let moved = start;
  let said = 0;
  let outcome = 'up';
  const first = {};
  try {
    for (;;) {
      const probe = await probeAgent(page);
      const now = Date.now();
      if (probe.state) first[probe.state] ??= now;
      const at = `${label} after ${Math.round((now - start) / 1000)} s`;
      const key = JSON.stringify([probe.state, probe.progress, probe.ready, probe.attached]);
      trace?.note(probe.notes);
      if (key !== seen || now - said >= HEARTBEAT) {
        if (key !== seen) {
          moved = now;
          trace?.moved();
        }
        seen = key;
        said = now;
        const line = `${at}: ${probe.unreachable ? 'no answer' : `${probe.state ?? 'no row'}${probe.progress ? ` ${probe.progress}` : ''}${probe.ready ? ', ready' : ''}${probe.attached ? ', attached' : ''}`}`;
        log(line);
        trace?.step(line);
      }
      if (probe.ready && probe.attached) {
        if (first.downloading) log(phases(label, first, start, now));
        return probe;
      }
      if (trace && now - moved >= GAP) await trace.gap(Math.round((now - moved) / 1000));
      const why =
        probe.state === 'failed'
          ? 'the agent install failed'
          : now - moved >= stall
            ? `the agent made no progress for ${Math.round(stall / 1000)} s`
            : now - start >= budget
              ? `the agent was not up within ${Math.round(budget / 1000)} s`
              : null;
      if (why) {
        outcome = why;
        const message = `${at}: ${why}\n${describe(probe, page)}`;
        await keepFailedInstall(page, label, message);
        throw new Error(message);
      }
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
  } finally {
    await trace?.save(outcome).catch((error) => log(`${label} trace: not saved: ${error.message}`));
  }
}

export const PACKAGE_BUDGET = 10 * 60 * 1000;
export const PACKAGE_STALL = 4 * 60 * 1000;

function packageProbe(id) {
  const model = document.querySelector('slicc-app')?.model ?? {};
  const row = model.updates?.packages?.().find((item) => item.id === id) ?? null;
  const progress = row?.progress;
  return {
    done: window.sliccActed?.[id],
    state: row?.state ?? null,
    progress: progress ? `${progress.phase} ${progress.done} of ${progress.total}` : null,
    error: row?.error ?? null,
    log: (row?.log ?? '').trim().split('\n').slice(-6),
  };
}

function packageEvidence([id, lockDir]) {
  const listing = async (dir, prefix) => {
    const lines = [];
    for await (const [name, handle] of dir.entries()) {
      if (handle.kind === 'directory') {
        lines.push(`${prefix}${name}/`, ...(await listing(handle, `${prefix}${name}/`)));
      } else {
        const file = await handle.getFile();
        lines.push(`${prefix}${name} ${file.size} ${new Date(file.lastModified).toISOString()}`);
      }
    }
    return lines;
  };
  return (async () => {
    const model = document.querySelector('slicc-app')?.model ?? {};
    const rows = model.updates?.packages?.() ?? [];
    const row = rows.find((item) => item.id === id) ?? null;
    let tmp = await navigator.storage.getDirectory();
    let lock = [];
    try {
      for (const part of lockDir.split('/')) tmp = await tmp.getDirectoryHandle(part);
      lock = await listing(tmp, '');
    } catch (error) {
      lock = [`${lockDir}: ${error.name}`];
    }
    return [
      `row: ${JSON.stringify({ state: row?.state, error: row?.error, version: row?.version })}`,
      `ls -la /${lockDir} (OPFS):`,
      ...lock.map((line) => `  ${line}`),
      'log:',
      row?.log ?? '',
    ].join('\n');
  })();
}

export const PACKAGE_PROBE = 5000;
const ROW_STATES = [
  'available',
  'queued',
  'installing',
  'updating',
  'removing',
  'failed',
  'installed',
  'outdated',
];
const PNPM_CODE = /^ERR_PNPM_[A-Z0-9_]{1,48}$/;
const ERRNOS = [
  'ECONNREFUSED',
  'ECONNRESET',
  'ENOTFOUND',
  'ETIMEDOUT',
  'EAI_AGAIN',
  'EINTEGRITY',
  'ENOENT',
  'EACCES',
  'EPERM',
  'ENOSPC',
  'EBUSY',
];
const RELEASE = /^\d{1,9}\.\d{1,9}\.\d{1,9}(?:-[0-9A-Za-z.-]{1,32})?$/;

export function packageFacts(id) {
  const row =
    document
      .querySelector('slicc-app')
      ?.model?.updates?.packages?.()
      .find((item) => item.id === id) ?? null;
  if (!row) return { row: false };
  const log = typeof row.log === 'string' ? row.log : '';
  const first = log.split('\n', 1)[0];
  const counts = [
    ...log.matchAll(/resolved (\d+), reused (\d+), downloaded (\d+), added (\d+)(, done)?/g),
  ].at(-1);
  const found = (pattern) => [...new Set(Array.from(log.matchAll(pattern), ([code]) => code))];
  const exit = /\bpnpm exited with (\d+)/.exec(log);
  return {
    row: true,
    state: row.state,
    began:
      typeof row.package === 'string' && first.startsWith(`${row.package}@`) && !/\s/.test(first),
    counts: counts ? counts.slice(1, 5).map(Number) : null,
    done: Boolean(counts?.[5]),
    codes: found(/\bERR_PNPM_[A-Z0-9_]+/g),
    errnos: found(
      /\b(?:ECONNREFUSED|ECONNRESET|ENOTFOUND|ETIMEDOUT|EAI_AGAIN|EINTEGRITY|ENOENT|EACCES|EPERM|ENOSPC|EBUSY)\b/g
    ),
    exit: exit ? Number(exit[1]) : null,
    warnings: log.split('\n').filter((line) => /\bWARN\b/.test(line)).length,
    version: row.version,
  };
}

const whole = (value) => Number.isSafeInteger(value) && value >= 0;
const listed = (list, keep) => (Array.isArray(list) ? list.filter(keep).slice(0, 4) : []);

export function describePackage(seen) {
  if (!seen) return `unknown, the page did not answer within ${PACKAGE_PROBE / 1000} s`;
  if (seen.row !== true) return 'the page lists no row for it';
  const counts =
    Array.isArray(seen.counts) && seen.counts.length === 4 && seen.counts.every(whole)
      ? seen.counts
      : null;
  const codes = listed(seen.codes, (code) => typeof code === 'string' && PNPM_CODE.test(code));
  const errnos = listed(seen.errnos, (code) => ERRNOS.includes(code));
  const version =
    seen.version === null
      ? 'not listed as installed'
      : typeof seen.version === 'string' && RELEASE.test(seen.version)
        ? `listed as installed at ${seen.version}`
        : 'listed with an unreadable version';
  return [
    `row ${ROW_STATES.includes(seen.state) ? seen.state : 'in an unknown state'}`,
    seen.began === true ? 'pnpm started' : 'no sign pnpm started',
    counts
      ? `pnpm last counted resolved ${counts[0]}, reused ${counts[1]}, downloaded ${counts[2]}, added ${counts[3]}${seen.done === true ? ', done' : ''}`
      : 'no pnpm progress count',
    codes.length ? `pnpm codes ${codes.join(' ')}` : 'no pnpm error code',
    whole(seen.exit) ? `pnpm exited with ${seen.exit}` : 'no pnpm exit status stated',
    errnos.length ? `error codes ${errnos.join(' ')}` : 'no system error code',
    whole(seen.warnings)
      ? `${seen.warnings} WARN line${seen.warnings === 1 ? '' : 's'}`
      : 'WARN lines unknown',
    version,
  ].join('; ');
}

export async function failedPackage(page, id, ms = PACKAGE_PROBE) {
  const seen = await page.within(ms, packageFacts, id).catch(() => null);
  return describePackage(seen);
}

export async function actPackage(
  page,
  id,
  action = 'install',
  { budget = PACKAGE_BUDGET, stall = PACKAGE_STALL, log = console.log } = {}
) {
  await page.evaluate(
    ([id, action]) => {
      window.sliccActed ??= {};
      window.sliccActed[id] = undefined;
      document
        .querySelector('slicc-app')
        .model.updates.actPackage(id, action)
        .then(
          () => 'ok',
          (error) => error.message
        )
        .then((result) => {
          window.sliccActed[id] = result;
        });
    },
    [id, action]
  );
  const start = Date.now();
  let seen = null;
  let moved = start;
  let said = 0;
  for (;;) {
    const probe = await page
      .evaluate(packageProbe, id)
      .catch((error) => ({ unreachable: error.message, log: [] }));
    const now = Date.now();
    const at = `${action} ${id} after ${Math.round((now - start) / 1000)} s`;
    if (probe.done !== undefined) {
      log(`${at}: ${probe.done}`);
      if (probe.done !== 'ok' && page.dir) {
        const evidence = await page
          .evaluate(packageEvidence, [id, 'tmp/pnpm-store-operation-locks-0'])
          .catch((error) => `no evidence: ${error.message}`);
        const agent = await agentState(page).catch((error) => `agent: ${error.message}`);
        await writeFile(
          new URL(`${action}-${id}-failed.log`, page.dir),
          `${at}: ${probe.done}\n${evidence}\nagent:\n${agent}\n`
        ).catch(() => {});
      }
      return probe.done;
    }
    const key = JSON.stringify([probe.state, probe.progress, probe.unreachable]);
    if (key !== seen || now - said >= HEARTBEAT) {
      if (key !== seen) moved = now;
      seen = key;
      said = now;
      log(
        `${at}: ${probe.unreachable ? 'no answer' : `${probe.state}${probe.progress ? ` ${probe.progress}` : ''}`}`
      );
    }
    const why =
      now - moved >= stall
        ? `no progress for ${Math.round(stall / 1000)} s`
        : now - start >= budget
          ? `not done within ${Math.round(budget / 1000)} s`
          : null;
    if (why)
      throw new Error(
        [
          `${at}: ${why}`,
          probe.unreachable
            ? `the page did not answer: ${probe.unreachable}`
            : `${id} ${probe.state}${probe.progress ? ` (${probe.progress})` : ''}`,
          ...(probe.error ? [`error: ${probe.error}`] : []),
          ...(probe.log.length ? ['log:', ...probe.log.map((line) => `  ${line}`)] : []),
          ...(page.console?.length
            ? ['console:', ...page.console.slice(-15).map((line) => `  ${line}`)]
            : []),
        ].join('\n')
      );
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
}

export async function listsAccount(page, id, ms = 30000) {
  await page
    .within(
      ms,
      (id) =>
        !!document
          .querySelector('slicc-app')
          .model.settings?.accounts?.()
          .some((account) => account.id === id),
      id
    )
    .catch(async (error) => {
      throw new Error(
        `${id} is not among the accounts: ${error.message}\n${await agentState(page)}`
      );
    });
}

export async function connected(page, id, ms = 60000) {
  await page
    .within(
      ms,
      (id) =>
        document
          .querySelector('slicc-app')
          .model.settings.accounts()
          .find((account) => account.id === id)?.status === 'connected',
      id
    )
    .catch(async (error) => {
      throw new Error(`${id} did not connect: ${error.message}\n${await agentState(page)}`);
    });
}

const VAULT_READY = 60000;

function vaultProbe() {
  const vault = document.querySelector('slicc-app')?.model?.vault;
  const seen = vault?.diagnostics?.() ?? null;
  const at = (time) =>
    Number.isFinite(time) && Number.isFinite(seen?.createdAt)
      ? Math.round((time - seen.createdAt) / 1000)
      : null;
  const availability = vault?.availability?.() ?? null;
  return {
    availability:
      availability === null || ['connecting', 'waiting', 'locked', 'ready'].includes(availability)
        ? availability
        : 'unknown',
    frames: document.querySelectorAll('iframe[data-vault="core"]').length,
    seen: seen && {
      welcomed: seen.welcomed === true,
      locked: typeof seen.locked === 'boolean' ? seen.locked : null,
      status: seen.statusNull === false,
      capabilities: Array.isArray(seen.capabilityKeys)
        ? seen.capabilityKeys.filter((key) => /^[A-Za-z][A-Za-z0-9_-]{0,39}$/.test(key))
        : [],
      version:
        typeof seen.version === 'string' && /^[0-9][0-9A-Za-z.+-]{0,39}$/.test(seen.version)
          ? seen.version
          : null,
      loads: Number.isSafeInteger(seen.loads) ? seen.loads : null,
      loaded: at(seen.loadedAt),
      hello: at(seen.helloAt),
      welcome: at(seen.welcomedAt),
      age: at(Date.now()),
    },
  };
}

function describeVault(probe) {
  if (!probe) return 'the page did not answer';
  const frames = `${probe.frames} core frame${probe.frames === 1 ? '' : 's'}`;
  if (!probe.availability) return `seven has no vault port; ${frames}`;
  const { seen } = probe;
  if (!seen) return `availability ${probe.availability}; ${frames}; no diagnostics`;
  const when = (name, value) => `${name} ${value === null ? 'never' : `at ${value} s`}`;
  const loads =
    seen.loads === null ? 'loads unknown' : `${seen.loads} load${seen.loads === 1 ? '' : 's'}`;
  return [
    `availability ${probe.availability}`,
    `${frames}, ${loads}`,
    `page port ${seen.age === null ? 'of unknown age' : `${seen.age} s old`}: ${[
      when('loaded', seen.loaded),
      when('hello', seen.hello),
      when('welcome', seen.welcome),
    ].join(', ')}`,
    seen.welcomed ? 'welcomed' : 'not welcomed',
    seen.status
      ? `status locked ${seen.locked}, version ${seen.version ?? 'unknown'}, capabilities ${seen.capabilities.join(' ') || 'none'}`
      : 'no status',
  ].join('; ');
}

export async function vaultReady(page, { ms = VAULT_READY, log = console.log } = {}) {
  const start = Date.now();
  const at = () => `vault after ${Math.round((Date.now() - start) / 1000)} s`;
  try {
    await page.within(
      ms,
      () => document.querySelector('slicc-app')?.model?.vault?.availability() === 'ready'
    );
  } catch (error) {
    const probe = await page.evaluate(vaultProbe).catch(() => null);
    throw new Error(
      `${at()}: not ready within ${Math.round(ms / 1000)} s: ${describeVault(probe)}`,
      { cause: error }
    );
  }
  log(`${at()}: ready`);
}

export const VAULT_NAMES = {
  'amazon-bedrock': 'AWS_BEARER_TOKEN_BEDROCK',
  adobe: 'ADOBE_IMS_TOKEN',
};

export async function connectAccount(page, id, key) {
  return page.evaluate(
    async ({ id, key, name }) => {
      const { vault, settings } = document.querySelector('slicc-app').model;
      const was = globalThis.sliccValueEntry;
      globalThis.sliccValueEntry = false;
      const sealing = vault.put(name, key, undefined, { kind: 'model', provider: id });
      globalThis.sliccValueEntry = was;
      await sealing;
      if (id !== 'adobe') return settings.connect(id);
    },
    { id, key, name: VAULT_NAMES[id] }
  );
}
