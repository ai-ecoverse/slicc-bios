import assert from 'node:assert/strict';
import test from 'node:test';
import { hosted, nativeFederation } from './native-federation.mjs';
import { exe, invoke, published, setup } from './published-playwright-goto.mjs';
import { within } from './remote-cdp-waits.mjs';

async function measure(t, tab, command, first, final, gets) {
  const loaded = Promise.withResolvers();
  let rootCommit = false;
  let rootLoad = false;
  const commit = (frame) => {
    if (frame === tab.mainFrame()) rootCommit = frame.url() === final;
  };
  const load = () => {
    if (rootCommit && tab.url() === final) {
      rootLoad = true;
      loaded.resolve();
    }
  };
  tab.on('framenavigated', commit);
  tab.on('load', load);
  const seen = () => ({
    firstGET: gets.get(first) ?? 0,
    finalGET: gets.get(final) ?? 0,
    rootCommit,
    rootLoad,
  });
  let exit = 'not-seen';
  try {
    exit = await within(
      command('goto', first),
      30000,
      () => `published goto exit: ${JSON.stringify(seen())}`
    );
    await within(
      loaded.promise,
      10000,
      () => `root load after goto: ${JSON.stringify(seen())}`
    ).catch(() => {});
    return { exit, ...seen() };
  } finally {
    tab.off('framenavigated', commit);
    tab.off('load', load);
    t.diagnostic(
      `published goto ${new URL(first).pathname}: ${JSON.stringify({ exit, ...seen() })}`
    );
  }
}

for (const version of ['1.92.2', '1.94.0'])
  test(
    `published playwright-cli 2.16.3: direct goto and two cross-site redirects on native link ${version}`,
    hosted,
    async (t) => {
      const { direct, redirects, gets, page, context, runtime } = await nativeFederation(
        t,
        version
      );
      const installed = await page.evaluate(setup, [exe, await published()]);
      assert.deepEqual(installed, {
        code: 0,
        exactVersion: true,
        route: 'link',
        extension: undefined,
      });
      const command = (...args) => page.evaluate(invoke, [exe, ['--runtime', runtime, ...args]]);
      const [tab, opened] = await Promise.all([
        context.waitForEvent('page', { timeout: 30000 }),
        within(command('open', 'about:blank'), 30000, 'published open on linked browser'),
      ]);
      assert.equal(opened, 0, 'published open exit');
      assert.equal(tab.url(), 'about:blank');
      const rows = [];
      for (const [first, final] of [[direct, direct], ...redirects])
        rows.push(await measure(t, tab, command, first, final, gets));
      for (const row of rows)
        assert.deepEqual(row, {
          exit: 0,
          firstGET: 1,
          finalGET: 1,
          rootCommit: true,
          rootLoad: true,
        });
    }
  );
