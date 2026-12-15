import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { after, test } from 'node:test';
import { OWNER_LOCK } from '../../src/seed/tabs.js';
import { agentUp, boot, eventually, ready } from './bios.mjs';
import { launch } from './chrome.mjs';

const OLDER =
  'This profile was opened by a newer agent, and its sessions can’t be opened by the agent SLICC runs now. SLICC didn’t start it. Turn on Developer mode and install the newer agent from Install / Update, or wait until SLICC ships it.';

const UNRECORDED =
  'SLICC couldn’t record this agent’s profile version (storage full?), so it didn’t start it.';

const pinned = JSON.parse(
  await readFile(new URL('../../src/packages/agent/package.json', import.meta.url), 'utf8')
).dependencies['@ai-ecoverse/slicc-agent'];

const chrome = await launch({ tools: false, agent: true, timeout: 120000 });
after(() => chrome.close());

const relabel = (page, version) =>
  page.evaluate(async (version) => {
    let dir = await navigator.storage.getDirectory();
    for (const part of ['opt', 'agent', 'node_modules', '@ai-ecoverse', 'slicc-agent'])
      dir = await dir.getDirectoryHandle(part);
    const handle = await dir.getFileHandle('package.json');
    const manifest = JSON.parse(await (await handle.getFile()).text());
    const was = manifest.version;
    const writable = await handle.createWritable();
    await writable.write(JSON.stringify({ ...manifest, version }, null, 2));
    await writable.close();
    return was;
  }, version);

const marker = (page, data) =>
  page.evaluate(async (data) => {
    const root = await navigator.storage.getDirectory();
    const dir = await root.getDirectoryHandle('.slicc', { create: true });
    if (data === null) {
      await dir.removeEntry('agent-profile.json').catch(() => {});
      return;
    }
    const writable = await (
      await dir.getFileHandle('agent-profile.json', { create: true })
    ).createWritable();
    await writable.write(data);
    await writable.close();
  }, data);

async function refused(page) {
  await page.goto('/');
  await ready(page);
  return page.within(
    5 * 60 * 1000,
    (text) => {
      const { updates, notices, agent } = document.querySelector('slicc-app').model;
      const row = updates.list().find((item) => item.id === 'agent');
      if (row?.state !== 'failed' || row.error !== text) return null;
      if (!notices.list().some((item) => item.id === 'agent:older')) return null;
      return {
        error: row.error,
        agents: agent?.list?.().length ?? 0,
      };
    },
    OLDER
  );
}

const BELOW_SCHEMA = ['6.19.15', '8.13.0'];
const BELOW_PROFILE = [...BELOW_SCHEMA, '9.0.0'];

const refusals = (page, label) =>
  page.console.filter((line) => line.includes(`agent ${label} is older than this profile`)).length;

async function refusesOlder(page, t, labels = BELOW_PROFILE) {
  t.after(() => relabel(page, pinned).catch(() => {}));
  for (const label of labels) {
    const before = refusals(page, label);
    await relabel(page, label);
    const seen = await refused(page);
    await eventually(() =>
      assert.ok(refusals(page, label) > before, `seven didn't try the agent labelled ${label}`)
    );
    assert.equal(seen.error, OLDER, label);
    assert.equal(seen.agents, 0, label);
  }
}

const profile = (page) =>
  page.evaluate(async () => {
    const root = await navigator.storage.getDirectory();
    const dir = await root.getDirectoryHandle('.slicc');
    const file = await (await dir.getFileHandle('agent-profile.json')).getFile();
    return JSON.parse(await file.text());
  });

const record = (page) => page.evaluate(() => localStorage.getItem('slicc-os.agent-schema'));

const markerText = (page) =>
  page.evaluate(async () => {
    const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle('.slicc');
    return (await (await dir.getFileHandle('agent-profile.json')).getFile()).text();
  });

const SCHEDULED = 15 * 60 * 1000;
const CHECKED = 5 * 60 * 1000;

function startGate({ lock, every }) {
  const gate = {
    armed: false,
    held: false,
    released: false,
    warned: 0,
    owned: null,
    timers: [],
    calls: [],
    check: null,
  };
  let holding = false;
  let release;
  const released = new Promise((resolve) => {
    release = resolve;
  });
  gate.release = () => {
    gate.released = true;
    release();
  };
  window.sliccStartGate = gate;
  const warn = console.warn;
  console.warn = function (...args) {
    if (String(args[0]).startsWith('the agent did not start')) {
      gate.warned += 1;
      if (gate.armed) {
        gate.armed = false;
        holding = true;
        setTimeout(() => {
          holding = false;
        });
      }
    }
    return warn.apply(this, args);
  };
  const directory = StorageManager.prototype.getDirectory;
  StorageManager.prototype.getDirectory = function (...args) {
    if (!holding) return directory.apply(this, args);
    holding = false;
    gate.held = true;
    return released.then(() => directory.apply(this, args));
  };
  const request = LockManager.prototype.request;
  LockManager.prototype.request = function (...args) {
    const [name, options, callback] = args;
    if (
      name !== lock ||
      gate.owned !== null ||
      !options?.ifAvailable ||
      typeof callback !== 'function'
    )
      return request.apply(this, args);
    return request.call(this, name, options, (taken) => {
      gate.owned = Boolean(taken);
      return callback(taken);
    });
  };
  const repeat = window.setInterval;
  window.setInterval = function (...args) {
    const [handler, delay] = args;
    if (delay === every) gate.timers.push({ handler, stack: String(new Error().stack) });
    return repeat.apply(this, args);
  };
  const moment = () => ({ warned: gate.warned, held: gate.held, released: gate.released });
  gate.seen = () => ({
    ...moment(),
    owned: gate.owned,
    calls: gate.calls.map((call) => ({ ...call })),
  });
  gate.pick = () => {
    const from = `${new URL('/os/os.js', location.href).href}:`;
    const caller = (stack) => stack.split('\n')[2]?.trim() ?? '';
    const mine = gate.timers.filter(
      ({ handler, stack }) => typeof handler === 'function' && caller(stack).includes(from)
    );
    if (mine.length === 1) gate.check = mine[0].handler;
    return {
      ...gate.seen(),
      from,
      matched: mine.length,
      timers: gate.timers.map(({ handler, stack }) => ({
        handler: typeof handler === 'function' ? handler.name || 'anonymous' : typeof handler,
        caller: caller(stack),
      })),
    };
  };
  gate.tick = (label) => {
    const call = { label, state: 'pending', error: null, at: moment(), settled: null };
    gate.calls.push(call);
    const settle = (state, error) => {
      call.state = state;
      call.error = error === undefined ? null : String(error?.message ?? error);
      call.settled = moment();
    };
    let result;
    try {
      result = gate.check.call(window);
    } catch (error) {
      settle('threw', error);
      return call.state;
    }
    if (typeof result?.then !== 'function') {
      settle('not a promise', result);
      return call.state;
    }
    result.then(
      () => settle('fulfilled'),
      (error) => settle('rejected', error)
    );
    return call.state;
  };
}

async function checkedBoot(page) {
  const booted = await page
    .within(CHECKED, () => import('/os/start.js').then(() => window.sliccStartGate.pick()))
    .catch((error) => {
      throw new Error(
        `seven's /os/start.js didn't settle its top-level await start() within ${CHECKED / 1000} s, so the boot's update check() didn't finish\n${error.message}`,
        { cause: error }
      );
    });
  const seen = JSON.stringify(booted);
  assert.equal(
    booted.owned,
    true,
    `the page didn't take seven's owner lock as it loaded, so its settled start() didn't wait for its own boot check(): ${seen}`
  );
  assert.equal(
    booted.matched,
    1,
    `expected exactly one ${SCHEDULED / 1000} s setInterval called from ${booted.from}, the update check's timer: ${seen}`
  );
  assert.equal(booted.warned, 1, `the boot's refused start warns once: ${seen}`);
  assert.deepEqual(booted.calls, [], seen);
  return booted;
}

test('a profile a 6.x agent last opened upgrades to the pinned agent one way, and seven then never starts an agent labelled 6.x, 8.x or 9.x on it by the pinned agent’s marker, nor 6.x or 8.x by its own record, while an agent labelled 9.x starts on a 9.0.0 marker and one labelled 7.x after one labelled 8.x', {
  timeout: 20 * 60 * 1000,
}, async (t) => {
  const page = await chrome.page(t);
  await boot(page);
  await agentUp(page);
  assert.match(pinned, /^10\./);

  await t.test(
    'a profile a 6.x agent opened starts the pinned agent, which marks it, and seven records it',
    async () => {
      await marker(page, null);
      await page.evaluate(() => localStorage.setItem('slicc-os.agent-schema', '1'));
      await page.goto('/');
      await ready(page);
      await agentUp(page);
      assert.equal(await record(page), '3');
      assert.deepEqual(await profile(page), { durableSchema: 3, profile: 1, agent: pinned });
      assert.equal(
        await page.evaluate(() =>
          document
            .querySelector('slicc-app')
            .model.notices.list()
            .some((item) => item.id === 'agent:older')
        ),
        false
      );
    }
  );

  await t.test(
    'a bare record above 3 that names no agent yields to a readable schema 3 marker, so the pinned agent starts and the record heals to 3',
    async () => {
      await marker(page, JSON.stringify({ durableSchema: 3, agent: pinned }));
      await page.evaluate(() => {
        localStorage.removeItem('slicc-os.agent-schema-by');
        localStorage.setItem('slicc-os.agent-schema', '4');
      });
      await page.goto('/');
      await ready(page);
      await agentUp(page);
      assert.equal(await record(page), '3');
      assert.deepEqual(
        await page.evaluate(() => JSON.parse(localStorage.getItem('slicc-os.agent-schema-by'))),
        { schema: 3, agent: pinned }
      );
    }
  );

  await t.test(
    'seven records schema 2 for an agent labelled 8.x, so one labelled 7.x starts after it over a synthetic 8.x marker, since the relabelled pinned agent writes its own schema',
    async (t) => {
      await marker(page, null);
      await page.evaluate(() => localStorage.removeItem('slicc-os.agent-schema'));
      await relabel(page, '8.0.0');
      t.after(() => relabel(page, pinned).catch(() => {}));
      await page.goto('/');
      await ready(page);
      await agentUp(page, { label: 'the agent labelled 8.0.0' });
      assert.equal(await record(page), '2');
      await marker(page, JSON.stringify({ durableSchema: 2, agent: '8.0.0' }));
      await relabel(page, '7.34.0');
      await page.goto('/');
      await ready(page);
      await agentUp(page, { label: 'the agent labelled 7.34.0 after 8.0.0' });
      assert.equal(await record(page), '2');
      assert.equal(
        await page.evaluate(() =>
          document
            .querySelector('slicc-app')
            .model.notices.list()
            .some((item) => item.id === 'agent:older')
        ),
        false
      );
    }
  );

  await t.test(
    'the marker the pinned agent writes, schema 3 with profile 1, refuses an agent labelled 6.x, 8.x or 9.x, and stays as the pinned agent wrote it',
    async (t) => {
      await marker(page, null);
      await page.evaluate(() => localStorage.removeItem('slicc-os.agent-schema'));
      await page.goto('/');
      await ready(page);
      await agentUp(page);
      assert.deepEqual(await profile(page), { durableSchema: 3, profile: 1, agent: pinned });
      const written = await markerText(page);
      await page.evaluate(() => localStorage.removeItem('slicc-os.agent-schema'));
      await refusesOlder(page, t);
      assert.equal(await markerText(page), written);
    }
  );

  await t.test(
    'with no marker, seven’s own record refuses an agent labelled 6.x or 8.x',
    async (t) => {
      await marker(page, null);
      await page.evaluate(() => localStorage.setItem('slicc-os.agent-schema', '3'));
      await refusesOlder(page, t, BELOW_SCHEMA);
    }
  );

  await t.test('an unreadable marker refuses an agent labelled 6.x, 8.x or 9.x too', async (t) => {
    await page.evaluate(() => localStorage.removeItem('slicc-os.agent-schema'));
    await marker(page, 'not json');
    await refusesOlder(page, t);
  });

  await t.test(
    'a marker that exists but can’t be read as a file refuses an agent labelled 6.x, 8.x or 9.x',
    async (t) => {
      await marker(page, null);
      await page.evaluate(async () => {
        const root = await navigator.storage.getDirectory();
        const dir = await root.getDirectoryHandle('.slicc', { create: true });
        await dir.getDirectoryHandle('agent-profile.json', { create: true });
      });
      t.after(async () => {
        await page
          .evaluate(async () => {
            const root = await navigator.storage.getDirectory();
            const dir = await root.getDirectoryHandle('.slicc');
            await dir.removeEntry('agent-profile.json', { recursive: true });
          })
          .catch(() => {});
      });
      await refusesOlder(page, t);
    }
  );

  await t.test(
    'a valid schema 3 marker without a profile number, as 9.0.0 writes it, lets an agent labelled 9.x start, so the refusal above comes from profile 1',
    async (t) => {
      await page.evaluate(() => localStorage.removeItem('slicc-os.agent-schema'));
      await marker(page, JSON.stringify({ durableSchema: 3, agent: '9.0.0' }));
      await relabel(page, '9.0.0');
      t.after(() => relabel(page, pinned).catch(() => {}));
      await page.goto('/');
      await ready(page);
      await agentUp(page, { label: 'the agent labelled 9.0.0 on a 9.0.0 marker' });
      assert.equal(await record(page), '3');
      assert.equal(
        await page.evaluate(() =>
          document
            .querySelector('slicc-app')
            .model.notices.list()
            .some((item) => item.id === 'agent:older')
        ),
        false
      );
    }
  );

  await t.test('a marker above 3 refuses the pinned agent', async () => {
    await page.evaluate(() => localStorage.removeItem('slicc-os.agent-schema'));
    await marker(page, JSON.stringify({ durableSchema: 4, agent: '11.0.0' }));
    const seen = await refused(page);
    assert.equal(seen.error, OLDER);
    assert.equal(seen.agents, 0);
    await marker(page, null);
  });

  await t.test(
    'an automatic check keeps a refused row failed, keeps the notice, and does not launch again',
    async (t) => {
      await page.evaluate(() => localStorage.removeItem('slicc-os.agent-schema'));
      await marker(page, JSON.stringify({ durableSchema: 4, agent: '11.0.0' }));
      t.after(() => marker(page, null).catch(() => {}));
      const before = page.console.filter((line) => line.includes('the agent did not start')).length;
      const seen = await refused(page);
      assert.equal(seen.error, OLDER);
      assert.equal(seen.agents, 0);
      const checkedAt = await page.evaluate(() => {
        const { updates } = document.querySelector('slicc-app').model;
        window.agentStates = [];
        const note = () => {
          const row = updates.list().find((item) => item.id === 'agent');
          if (row) window.agentStates.push(row.state);
        };
        note();
        updates.on('items', note);
        return updates.list().find((item) => item.id === 'bios')?.checkedAt ?? null;
      });
      assert.equal(await page.evaluate(() => document.visibilityState), 'visible');
      await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
      await page.until((before) => {
        const bios = document
          .querySelector('slicc-app')
          .model.updates.list()
          .find((item) => item.id === 'bios');
        return bios?.checkedAt != null && bios.checkedAt !== before;
      }, checkedAt);
      await page.until(() => {
        const items = document.querySelector('slicc-app').model.updates.list();
        return items.every(
          (item) => !/checking|downloading|linking|starting|queued/.test(item.state)
        );
      });
      const after = await page.evaluate(() => {
        const { updates, notices, agent } = document.querySelector('slicc-app').model;
        const row = updates.list().find((item) => item.id === 'agent');
        return {
          state: row?.state ?? null,
          error: row?.error ?? null,
          notice: notices.list().some((item) => item.id === 'agent:older'),
          agents: agent?.list?.().length ?? 0,
          states: window.agentStates,
        };
      });
      assert.equal(after.state, 'failed');
      assert.equal(after.error, OLDER);
      assert.equal(after.notice, true);
      assert.equal(after.agents, 0);
      assert.equal(after.states.includes('current'), false, after.states.join(','));
      assert.equal(
        page.console.filter((line) => line.includes('the agent did not start')).length - before,
        1,
        page.console.filter((line) => line.includes('the agent did not start')).join('\n')
      );
    }
  );

  await t.test(
    'after a profile change, two overlapping automatic checks, called as the 15-minute timer calls them, try the refused agent once between them, even with storage held right after the refusal, and a later one not at all',
    async (t) => {
      await page.evaluate(() => localStorage.removeItem('slicc-os.agent-schema'));
      await marker(page, JSON.stringify({ durableSchema: 4, agent: '11.0.0' }));
      const { identifier } = await page.init(
        `() => (${startGate})(${JSON.stringify({ lock: OWNER_LOCK, every: SCHEDULED })})`
      );
      t.after(async () => {
        await page.send('Page.removeScriptToEvaluateOnNewDocument', { identifier }).catch(() => {});
        await page.evaluate(() => window.sliccStartGate?.release()).catch(() => {});
        await marker(page, null).catch(() => {});
      });
      const before = page.console.filter((line) => line.includes('the agent did not start')).length;
      const seen = await refused(page);
      assert.equal(seen.error, OLDER);
      const booted = await checkedBoot(page);
      await marker(page, JSON.stringify({ durableSchema: 5, agent: '12.0.0' }));
      const tick = (label) =>
        page.evaluate((label) => {
          const gate = window.sliccStartGate;
          if (label === 'first') gate.armed = true;
          return { state: gate.tick(label), ...gate.seen() };
        }, label);
      const watched = (what, predicate, ...args) =>
        page.until(predicate, ...args).catch(async (error) => {
          const now = await page
            .evaluate(() => window.sliccStartGate?.seen() ?? null)
            .catch((failed) => failed.message);
          const said = `waited for ${what}: ${JSON.stringify({ booted, now })}`;
          throw new Error(`${said}\n${error.message}`, { cause: error });
        });
      const settled = (index) =>
        watched(
          `the ${['first', 'second', 'third'][index]} check's promise to settle`,
          (index) => {
            const gate = window.sliccStartGate;
            return gate.calls[index].state !== 'pending' && gate.seen();
          },
          index
        );
      const started = await tick('first');
      assert.equal(started.state, 'pending', JSON.stringify({ booted, started }));
      const first = await watched(
        "the first check's refused start, or its promise to settle",
        () => {
          const gate = window.sliccStartGate;
          return (gate.warned >= 2 || gate.calls[0].state !== 'pending') && gate.seen();
        }
      );
      assert.equal(first.warned, 2, JSON.stringify({ booted, first }));
      const second = await tick('second');
      assert.equal(second.state, 'pending', JSON.stringify({ booted, first, second }));
      const overlapped = await settled(1);
      await page.evaluate(() => window.sliccStartGate.release());
      const both = await watched('both checks’ promises to settle after the release', () => {
        const gate = window.sliccStartGate;
        return gate.calls.every((call) => call.state !== 'pending') && gate.seen();
      });
      const seenBy = JSON.stringify({ booted, first, overlapped, both });
      assert.equal(overlapped.released, false, seenBy);
      assert.deepEqual(
        both.calls.map((call) => [call.label, call.state]),
        [
          ['first', 'fulfilled'],
          ['second', 'fulfilled'],
        ],
        seenBy
      );
      const after = await page.evaluate(() => {
        const { updates, notices, agent } = document.querySelector('slicc-app').model;
        const row = updates.list().find((item) => item.id === 'agent');
        return {
          state: row?.state ?? null,
          error: row?.error ?? null,
          notice: notices.list().some((item) => item.id === 'agent:older'),
          agents: agent?.list?.().length ?? 0,
        };
      });
      assert.equal(both.warned, 2, seenBy);
      assert.equal(after.state, 'failed', seenBy);
      assert.equal(after.error, OLDER);
      assert.equal(after.notice, true);
      assert.equal(after.agents, 0);
      const third = await tick('third');
      assert.equal(third.state, 'pending', JSON.stringify({ ...JSON.parse(seenBy), third }));
      const later = await settled(2);
      const seenLater = JSON.stringify({ ...JSON.parse(seenBy), later });
      assert.equal(later.calls[2].state, 'fulfilled', seenLater);
      assert.equal(later.warned, 2, seenLater);
      assert.equal(
        page.console.filter((line) => line.includes('the agent did not start')).length - before,
        2,
        page.console.filter((line) => line.includes('the agent did not start')).join('\n')
      );
    }
  );

  await t.test('a marker change after the refusal lets seven start the agent', async (t) => {
    await page.evaluate(() => localStorage.removeItem('slicc-os.agent-schema'));
    await marker(page, JSON.stringify({ durableSchema: 4, agent: '11.0.0' }));
    const seen = await refused(page);
    assert.equal(seen.error, OLDER);
    assert.equal(seen.agents, 0);
    await marker(page, null);
    t.after(() => marker(page, null).catch(() => {}));
    await page.evaluate(() => {
      window.sliccRetry = document
        .querySelector('slicc-app')
        .model.updates.act('agent', 'retry')
        .then(
          () => 'done',
          (error) => error.message
        );
    });
    assert.equal(await page.until(() => window.sliccRetry), 'done');
    await agentUp(page);
    assert.equal(
      await page.evaluate(() =>
        document
          .querySelector('slicc-app')
          .model.notices.list()
          .some((item) => item.id === 'agent:older')
      ),
      false
    );
    assert.equal(await record(page), '3');
  });

  await t.test(
    'an explicit Retry after a refusal attempts a start again with nothing changed',
    async (t) => {
      await page.evaluate(() => localStorage.removeItem('slicc-os.agent-schema'));
      await marker(page, JSON.stringify({ durableSchema: 4, agent: '11.0.0' }));
      t.after(() => marker(page, null).catch(() => {}));
      const before = page.console.filter((line) => line.includes('the agent did not start')).length;
      const seen = await refused(page);
      assert.equal(seen.error, OLDER);
      assert.equal(seen.agents, 0);
      await page.evaluate(() => {
        window.sliccRetry = document
          .querySelector('slicc-app')
          .model.updates.act('agent', 'retry')
          .then(
            () => 'done',
            (error) => error.message
          );
      });
      assert.equal(await page.until(() => window.sliccRetry), 'done');
      const after = await page.evaluate(() => {
        const { updates, notices, agent } = document.querySelector('slicc-app').model;
        const row = updates.list().find((item) => item.id === 'agent');
        return {
          state: row?.state ?? null,
          error: row?.error ?? null,
          notice: notices.list().some((item) => item.id === 'agent:older'),
          agents: agent?.list?.().length ?? 0,
        };
      });
      assert.equal(after.state, 'failed');
      assert.equal(after.error, OLDER);
      assert.equal(after.notice, true);
      assert.equal(after.agents, 0);
      assert.equal(
        page.console.filter((line) => line.includes('the agent did not start')).length - before,
        2,
        page.console.filter((line) => line.includes('the agent did not start')).join('\n')
      );
    }
  );

  await t.test(
    'a first start of the pinned agent whose profile version can’t be recorded is refused',
    async (t) => {
      await page.evaluate(() => {
        localStorage.removeItem('slicc-os.agent-schema');
        const set = Storage.prototype.setItem;
        window.sliccSet = set;
        Storage.prototype.setItem = function (key, value) {
          if (key === 'slicc-os.agent-schema') throw new DOMException('full', 'QuotaExceededError');
          return set.call(this, key, value);
        };
      });
      t.after(async () => {
        await page
          .evaluate(() => {
            if (window.sliccSet) Storage.prototype.setItem = window.sliccSet;
          })
          .catch(() => {});
      });
      await page.evaluate(() => {
        void document
          .querySelector('slicc-app')
          .model.updates.act('agent', 'retry')
          .catch(() => {});
      });
      const error = await page.within(
        5 * 60 * 1000,
        (text) => {
          const row = document
            .querySelector('slicc-app')
            .model.updates.list()
            .find((item) => item.id === 'agent');
          return row?.state === 'failed' && row.error === text ? row.error : null;
        },
        UNRECORDED
      );
      assert.equal(error, UNRECORDED);
      assert.equal(await record(page), null);
    }
  );

  await t.test(
    'an automatic check starts the agent once recording the profile version works again',
    async () => {
      assert.equal(
        await page.evaluate(() => {
          const row = document
            .querySelector('slicc-app')
            .model.updates.list()
            .find((item) => item.id === 'agent');
          return row?.error ?? null;
        }),
        UNRECORDED
      );
      await page.evaluate(() => {
        if (window.sliccSet) Storage.prototype.setItem = window.sliccSet;
      });
      assert.equal(await page.evaluate(() => document.visibilityState), 'visible');
      await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
      await page.until(() => {
        const row = document
          .querySelector('slicc-app')
          .model.updates.list()
          .find((item) => item.id === 'agent');
        return row && row.state !== 'failed';
      });
      await agentUp(page);
      assert.equal(await record(page), '3');
      assert.equal(
        await page.evaluate(() =>
          document
            .querySelector('slicc-app')
            .model.notices.list()
            .some((item) => item.id === 'agent:older')
        ),
        false
      );
    }
  );

  await t.test(
    'with no marker and no record, the pinned agent starts and seven records it',
    async () => {
      await marker(page, null);
      await page.evaluate(() => localStorage.removeItem('slicc-os.agent-schema'));
      await page.goto('/');
      await ready(page);
      await agentUp(page);
      assert.equal(await record(page), '3');
      assert.deepEqual(await profile(page), { durableSchema: 3, profile: 1, agent: pinned });
      assert.deepEqual(page.errors, []);
    }
  );
});
