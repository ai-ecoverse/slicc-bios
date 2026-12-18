import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  automaticCheckKeepsRefusal,
  chrome,
  marker,
  markerAboveThreeRefuses,
  OLDER,
  overlappingChecksRefuse,
  ownRecordRefuses,
  pinned,
  pinnedMarkerRefuses,
  profile,
  profilelessMarkerStarts,
  record,
  refused,
  relabel,
  UNRECORDED,
  unreadableFileRefuses,
  unreadableMarkerRefuses,
} from './agent-downgrade-fixture.mjs';
import { agentUp, boot, ready } from './bios.mjs';

test('a profile a 6.x agent last opened upgrades to the pinned agent one way, and seven then never starts an agent labelled 6.x, 8.x or 9.x on it by the pinned agent’s marker, nor 6.x or 8.x by its own record, while an agent labelled 9.x starts on a 9.0.0 marker and one labelled 7.x after one labelled 8.x', {
  timeout: 20 * 60 * 1000,
}, async (t) => {
  const page = await chrome.page(t);
  await page.init(() => {
    const key = 'probeStarts';
    const note = (entry) => {
      const list = JSON.parse(sessionStorage.getItem(key) ?? '[]');
      list.push({
        at: Date.now(),
        doc: performance.timeOrigin,
        vis: document.visibilityState,
        ...entry,
      });
      sessionStorage.setItem(key, JSON.stringify(list));
    };
    window.probeNote = note;
    const warn = console.warn;
    console.warn = function (...args) {
      const text = String(args[0]);
      if (/the agent did not/.test(text))
        note({
          warn: text.slice(0, 120),
          stack: String(new Error().stack)
            .split('\n')
            .slice(2, 9)
            .map((line) => line.trim()),
        });
      return warn.apply(this, args);
    };
    const request = LockManager.prototype.request;
    LockManager.prototype.request = function (...args) {
      const [name, options, callback] = args;
      if (typeof callback !== 'function' || !/agent|owner/i.test(name))
        return request.apply(this, args);
      return request.call(this, name, options, (lock) => {
        note({ lock: name, options: JSON.stringify(options), taken: Boolean(lock) });
        return callback(lock);
      });
    };
    document.addEventListener('visibilitychange', () =>
      note({ visibility: document.visibilityState })
    );
    note({ loaded: location.href });
  });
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
    pinnedMarkerRefuses({ page })
  );

  await t.test(
    'with no marker, seven’s own record refuses an agent labelled 6.x or 8.x',
    ownRecordRefuses({ page })
  );

  await t.test(
    'an unreadable marker refuses an agent labelled 6.x, 8.x or 9.x too',
    unreadableMarkerRefuses({ page })
  );

  await t.test(
    'a marker that exists but can’t be read as a file refuses an agent labelled 6.x, 8.x or 9.x',
    unreadableFileRefuses({ page })
  );

  await t.test(
    'a valid schema 3 marker without a profile number, as 9.0.0 writes it, lets an agent labelled 9.x start, so the refusal above comes from profile 1',
    profilelessMarkerStarts({ page })
  );

  await t.test('a marker above 3 refuses the pinned agent', markerAboveThreeRefuses({ page }));

  await page.evaluate(() => window.probeNote({ mark: 'automatic check starts' }));
  await t.test(
    'an automatic check keeps a refused row failed, keeps the notice, and does not launch again',
    automaticCheckKeepsRefusal({ page })
  );
  await page.evaluate(() => window.probeNote({ mark: 'automatic check ends' }));
  console.log(`starts probe: ${await page.evaluate(() => sessionStorage.getItem('probeStarts'))}`);

  await t.test(
    'after a profile change, two overlapping automatic checks, called as the 15-minute timer calls them, try the refused agent once between them, even with storage held right after the refusal, and a later one not at all',
    overlappingChecksRefuse({ page })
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
