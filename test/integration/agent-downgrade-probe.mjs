import {
  automaticCheckKeepsRefusal,
  chrome,
  countStarts,
  marker,
  markerAboveThreeRefuses,
  notStarted,
  refused,
} from './agent-downgrade-fixture.mjs';
import { agentUp, boot } from './bios.mjs';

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

async function opened(t, throttle) {
  const page = await chrome.page(t);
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

export async function loop(t, { pairs, throttle }) {
  const page = await opened(t, throttle);
  let flips = 0;
  for (let at = 1; at <= pairs; at += 1) {
    await taken(page);
    const lines = () => page.console.filter((line) => line.includes('the agent did not start'));
    page.console.length = 0;
    await markerAboveThreeRefuses({ page })();
    await noted(page, 'the marker-above-3 subtest ended');
    const afters = [];
    const failed = await automaticCheckKeepsRefusal({ page })({
      after: (fn) => afters.push(fn),
    }).then(
      () => null,
      (error) => error.message.split('\n').at(-1)
    );
    await noted(page, 'the automatic-check subtest ended');
    const said = lines().length;
    for (const fn of afters) await fn();
    const list = await taken(page);
    const warned = list.filter((entry) => entry.warn).length;
    if (failed || warned !== 2) {
      flips += 1;
      console.log(
        `probe: FLIP pair ${at}, throttle ${throttle}: ${failed}; ${warned} warnings in the pages, ${said} console lines\n    ${told(list)}`
      );
    } else if (at <= 2)
      console.log(`probe: normal pair ${at}, throttle ${throttle}\n    ${told(list)}`);
  }
  console.log(`probe: throttle ${throttle}: ${flips} flips in ${pairs} pairs`);
}

export async function held(t) {
  const page = await opened(t, 1);
  await taken(page);
  await page.evaluate(() => {
    localStorage.removeItem('slicc-os.agent-schema');
    sessionStorage.setItem('probe-hold', '1');
  });
  await marker(page, JSON.stringify({ durableSchema: 4, agent: '11.0.0' }));
  await refused(page);
  await page.until(() => Boolean(window.probe.gate.key));
  await noted(page, 'refused() returned; the boot check has not compared the profile yet');
  await marker(page, null);
  await noted(page, 'marker removed: the marker-above-3 subtest ended');
  await page.evaluate(() => {
    localStorage.removeItem('slicc-os.agent-schema');
    window.probe.gate.holdLock = true;
    window.probe.gate.key();
  });
  await page.until(() => Boolean(window.probe.gate.lock));
  await marker(page, JSON.stringify({ durableSchema: 4, agent: '11.0.0' }));
  const before = await notStarted(page);
  await noted(page, `marker written again, before=${before}`);
  await page.evaluate(() => window.probe.gate.lock());
  await page.until((before) => {
    const seen = Number(sessionStorage.getItem('slicc-test.agent-did-not-start') ?? 0);
    return seen > before;
  }, before);
  await refused(page);
  const counted = (await notStarted(page)) - before;
  console.log(`probe: held: counted ${counted}\n    ${told(await taken(page))}`);
  await marker(page, null);
}
