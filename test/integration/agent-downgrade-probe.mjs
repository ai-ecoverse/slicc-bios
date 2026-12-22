import { readFile } from 'node:fs/promises';
import { agentUp, boot, ready } from './bios.mjs';

const LOCK = 'slicc-agent-install';

function recordStarts(lock) {
  if (window !== window.top) return;
  let store;
  try {
    store = sessionStorage;
  } catch {
    return;
  }
  const note = (entry) => {
    const list = JSON.parse(store.getItem('probe') ?? '[]');
    list.push({ at: Date.now(), doc: Math.round(performance.timeOrigin), ...entry });
    store.setItem('probe', JSON.stringify(list));
  };
  const hold = store.getItem('probe-hold') === '1' && location.pathname === '/os/';
  if (hold) store.removeItem('probe-hold');
  const gate = { warned: false, key: null, lock: null, holdLock: false };
  window.probe = { note, gate };
  const parked = (name) =>
    new Promise((resolve) => {
      gate[name] = resolve;
      note({ held: name });
    });
  const warn = console.warn;
  console.warn = function (...args) {
    if (/^the agent did not/.test(String(args[0]))) {
      gate.warned = true;
      note({ warn: String(args[0]) });
    }
    return warn.apply(this, args);
  };
  const directory = StorageManager.prototype.getDirectory;
  StorageManager.prototype.getDirectory = function (...args) {
    if (hold && gate.warned && !gate.key && new Error().stack.includes('startKey'))
      return parked('key').then(() => directory.apply(this, args));
    return directory.apply(this, args);
  };
  const request = LockManager.prototype.request;
  LockManager.prototype.request = function (...args) {
    if (args[0] !== lock) return request.apply(this, args);
    note({ asked: lock });
    if (!gate.holdLock) return request.apply(this, args);
    gate.holdLock = false;
    return parked('lock').then(() => request.apply(this, args));
  };
  note({ loaded: location.pathname });
}

async function opened(t, throttle, { chrome, countStarts }, broken = null) {
  const page = await chrome.page(t);
  if (broken) chrome.overrides.set('/seed/refused-start.js', broken);
  await page.init(countStarts);
  await page.init(`() => (${recordStarts})(${JSON.stringify(LOCK)})`);
  await boot(page);
  await agentUp(page);
  if (throttle > 1) await page.send('Emulation.setCPUThrottlingRate', { rate: throttle });
  return page;
}

const noted = (page, mark) => page.evaluate((mark) => window.probe.note({ mark }), mark);

async function taken(page) {
  return page.evaluate(() => {
    const list = JSON.parse(sessionStorage.getItem('probe') ?? '[]');
    sessionStorage.removeItem('probe');
    return list;
  });
}

function told(list) {
  const docs = [];
  const [first] = list;
  return list
    .map(({ at, doc, ...entry }) => {
      if (!docs.includes(doc)) docs.push(doc);
      return `+${at - first.at} doc${docs.indexOf(doc)} ${Object.entries(entry)
        .map(([key, value]) => `${key}=${value}`)
        .join(' ')}`;
    })
    .join('\n    ');
}

const lines = (page) =>
  page.console.filter((line) => line.includes('the agent did not start')).length;

export async function loop(t, fixture, { pairs, throttle }) {
  const page = await opened(t, throttle, fixture);
  let flips = 0;
  for (let at = 1; at <= pairs; at += 1) {
    await taken(page);
    page.console.length = 0;
    await fixture.markerAboveThreeRefuses({ page })();
    const failed = await row(page, fixture);
    const list = await taken(page);
    const warned = list.filter((entry) => entry.warn).length;
    if (!failed && warned === 2) continue;
    flips += 1;
    console.log(
      `probe: FLIP pair ${at}, throttle ${throttle}: ${failed}; ${warned} warnings in the pages, ${lines(page)} console lines\n    ${told(list)}`
    );
  }
  console.log(`probe: throttle ${throttle}: ${flips} flips in ${pairs} pairs`);
}

async function row(page, { automaticCheckKeepsRefusal }) {
  const afters = [];
  const failed = await automaticCheckKeepsRefusal({ page })({
    after: (fn) => afters.push(fn),
  }).then(
    () => null,
    (error) => error.message.split('\n').filter(Boolean).slice(-3).join(' / ').slice(0, 300)
  );
  for (const fn of afters.reverse()) await fn();
  return failed;
}

const SKIP = 'return sameStart(refusedFor, key);';

export async function broken(t, name, fixture, runs) {
  const source = await readFile(
    new URL('../../src/seed/refused-start.js', import.meta.url),
    'utf8'
  );
  if (!source.includes(SKIP)) throw new Error('refused-start.js changed');
  const page = await opened(
    t,
    1,
    fixture,
    `${source.replace(SKIP, 'skips += 1; return skips === 1 && sameStart(refusedFor, key);')}\nlet skips = 0;\n`
  );
  const served = await page.evaluate(async () => (await fetch('/os/refused-start.js')).text());
  if (!served.includes('let skips = 0;')) throw new Error('seven is not broken');
  let caught = 0;
  for (let at = 1; at <= runs; at += 1) {
    const failed = await row(page, fixture);
    if (failed) caught += 1;
    console.log(`probe: broken seven, ${name} row, run ${at}: ${failed ?? 'passed'}`);
  }
  console.log(`probe: broken seven: the ${name} row failed ${caught} of ${runs} runs`);
}

export async function late(t, fixture, delays) {
  const { marker, notStarted, refused } = fixture;
  const page = await opened(t, 1, fixture);
  for (const delay of delays) {
    await taken(page);
    await page.evaluate(() => {
      localStorage.removeItem('slicc-os.agent-schema');
      sessionStorage.setItem('probe-hold', '1');
    });
    await marker(page, JSON.stringify({ durableSchema: 4, agent: '11.0.0' }));
    page.console.length = 0;
    await refused(page);
    await page.until(() => Boolean(window.probe.gate.key));
    await marker(page, null);
    await page.evaluate(() => {
      localStorage.removeItem('slicc-os.agent-schema');
      window.probe.gate.holdLock = true;
      window.probe.gate.key();
    });
    await page.until(() => Boolean(window.probe.gate.lock));
    await marker(page, JSON.stringify({ durableSchema: 4, agent: '11.0.0' }));
    const before = await notStarted(page);
    const said = lines(page);
    await page.evaluate((delay) => {
      const go = () => setTimeout(() => window.probe.gate.lock(), delay);
      if (delay < 0) addEventListener('pagehide', () => window.probe.gate.lock());
      else go();
    }, delay);
    await refused(page);
    const counted = (await notStarted(page)) - before;
    console.log(
      `probe: late ${delay} ms: counted ${counted}, console lines ${lines(page) - said}, in all ${lines(page)}`
    );
    await marker(page, null);
  }
}

export async function flood(t, fixture, runs) {
  const { chrome, notStarted } = fixture;
  const page = await opened(t, 1, fixture);
  let heard = [];
  chrome.cdp.on(({ method, params }) => {
    const text = method === 'Runtime.consoleAPICalled' ? String(params.args[0]?.value) : '';
    if (text.includes('flood')) heard.push(Number(text.split(' ').at(-1)));
  });
  let lossy = 0;
  for (let at = 1; at <= runs; at += 1) {
    heard = [];
    const before = await notStarted(page);
    await page.evaluate(() => {
      let sent = 0;
      let last = 0;
      const { port1, port2 } = new MessageChannel();
      port1.onmessage = () => {
        if (performance.now() - last >= 1) {
          last = performance.now();
          sent += 1;
          console.warn(`the agent did not start: flood ${sent}`);
        }
        port2.postMessage(0);
      };
      port2.postMessage(0);
    });
    await page.goto('/');
    await ready(page);
    const counted = (await notStarted(page)) - before;
    const lost = counted - heard.length;
    if (lost > 0) lossy += 1;
    console.log(
      `probe: flood ${at}: the page counted ${counted}, the console showed ${heard.length}, last heard ${heard.at(-1)}, lost ${lost}`
    );
  }
  console.log(`probe: flood: ${lossy} of ${runs} navigations lost console lines the page counted`);
}
