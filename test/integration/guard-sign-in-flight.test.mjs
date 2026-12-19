import assert from 'node:assert/strict';
import { test } from 'node:test';
import { signIn } from '../../src/seed/adobe.js';
import { PROTECTED } from '../../src/seed/guard.js';
import { sweep, watchOpened, watchSignIns } from '../../src/seed/held.js';
import { fakeBrowser, ORDINARY, OTHER, OWN, passed, refused } from './guard-fake.mjs';

function listing(browser) {
  return () => ({
    send(text) {
      const { id, method } = JSON.parse(text);
      if (method === 'Target.setDiscoverTargets') return;
      assert.equal(method, 'Target.getTargets');
      const targetInfos = [...browser.targets.values()].map(({ info }) => info);
      this.onmessage(JSON.stringify({ id, result: { targetInfos } }));
      browser.lastListing = targetInfos.map(({ targetId }) => targetId);
    },
    close() {},
  });
}

async function watched(t, owner, routes) {
  const watcher = watchOpened(owner);
  try {
    watcher.poke();
    for (const { browser, other } of routes) {
      const id = `${other}-watcher`;
      await t.waitFor(
        () => {
          assert.ok(
            browser.lastListing.includes(id),
            `waiting for ${id}; last listing: ${browser.lastListing}`
          );
          return true;
        },
        { timeout: 2000 }
      );
    }
  } finally {
    watcher.stop();
  }
}

for (const marked of [true, false])
  test(`beside a redacting link, an extension that ${marked ? 'identified' : 'could not identify'} the sign-in by its marker ${marked ? 'still drives' : 'holds'} an unrelated tab seven opened`, async (t) => {
    const hosts = {};
    const routes = ['extension', 'devtools', 'link:desktop/chrome'].map((name) => {
      const prefix = `${marked}-${name}`;
      const browser = fakeBrowser(t, { route: { kind: name.split(':')[0] } });
      const openerId = `${prefix}-seven`;
      browser.page(openerId, OWN);
      hosts[name] = listing(browser);
      return {
        browser,
        popup: `${prefix}-popup`,
        other: `${prefix}-other`,
        bySeven: { openerId, canAccessOpener: false },
        seesMarker: name === 'devtools' || (name === 'extension' && marked),
      };
    });
    const owner = { hosts: () => hosts, own: OWN };
    t.after(watchSignIns(owner));
    const navigated = Promise.withResolvers();
    const login = signIn({
      origin: OWN,
      force: true,
      open(marker) {
        for (const { browser, popup, bySeven, seesMarker } of routes)
          browser.page(popup, seesMarker ? marker : 'about:blank', bySeven);
        return {
          location: {
            set href(url) {
              for (const { browser, popup } of routes) browser.navigate(popup, OTHER);
              navigated.resolve(new URL(url).pathname);
            },
          },
          close() {},
        };
      },
    });
    const controller = new AbortController();
    const pending = login('adobe', () => ({ clientId: 'fixture-client', scopes: 'openid' }), {
      signal: controller.signal,
    });
    try {
      assert.equal(await Promise.race([navigated.promise, pending]), '/ims/authorize/v2');
      for (const observer of ['watcher', 'sweep']) {
        for (const { browser, other, bySeven } of routes)
          browser.page(`${other}-${observer}`, ORDINARY, bySeven);
        if (observer === 'watcher') await watched(t, owner, routes);
        else await sweep(owner);
        for (const { browser, popup, other, seesMarker } of routes) {
          const { result } = await passed(browser, 'Target.getTargets');
          const listed = result.targetInfos.map(({ targetId }) => targetId);
          assert.ok(
            !listed.includes(popup),
            `the sign-in on an ordinary page was listed: ${listed}`
          );
          await refused(
            browser,
            'Target.attachToTarget',
            { targetId: popup, flatten: true },
            undefined,
            PROTECTED
          );
          const id = `${other}-${observer}`;
          assert.equal(listed.includes(id), seesMarker, `listing for ${id}: ${listed}`);
          if (seesMarker) {
            const session = await browser.attach(id);
            const read = await passed(
              browser,
              'Runtime.evaluate',
              { expression: 'document.title' },
              session
            );
            assert.equal(read.result.result.value, 'ordinary content');
          } else {
            await refused(
              browser,
              'Target.attachToTarget',
              { targetId: id, flatten: true },
              undefined,
              PROTECTED
            );
          }
        }
      }
    } finally {
      controller.abort();
      await pending.catch(() => {});
    }
  });
