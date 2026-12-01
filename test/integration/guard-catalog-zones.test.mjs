import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import catalog from '@ai-ecoverse/slicc-browsers/catalog.json' with { type: 'json' };
import { flush, ordinary, protocol } from './guard-state-fixture.mjs';

const pages = catalog.protectedOrigins;
const guarded = ['seven.sliccy.ai', 'www.sliccy.ai', 'main--seven.sliccy.ai'];
const controls = ['echo.sliccy.ai', 'a.b.sliccy.ai', 'sliccy.ai'];
const own = pages.zones ? [] : guarded.map((host) => `https://${host}`);
catalog.protectedOrigins = {
  ...pages,
  domains: [],
  zones: [{ domain: 'sliccy.ai', unprotectedLabels: ['get', 'mcpcat', 'echo', 'lease-pilot'] }],
  hosts: ['vault.sliccy.ai'],
};
after(() => {
  catalog.protectedOrigins = pages;
});
const { credentials, guardProtected, protection } = await import('../../src/seed/guard.js?zones');

async function carriers(t, value) {
  const wire = protocol(t, (raw) => guardProtected(raw, own));
  const entry = wire.target('catalog-zones');
  const targetId = entry.info.targetId;
  const sessionId = await wire.attach(targetId);
  await wire.send('Page.enable', {}, sessionId);
  entry.info.title = value;
  const info = await wire.send('Target.getTargetInfo', { targetId });
  const mark = wire.delivered.length;
  const emit = (method, params) => wire.emit({ sessionId, method, params });
  emit('Page.windowOpen', {
    url: ordinary,
    windowName: value,
    windowFeatures: [],
    userGesture: true,
  });
  emit('Page.downloadWillBegin', {
    frameId: targetId,
    guid: 'download',
    url: ordinary,
    suggestedFilename: value,
  });
  emit('Page.frameNavigated', { frame: { ...entry.tree.frame, name: value } });
  await flush();
  const events = wire.delivered.slice(mark);
  const params = (method) => events.find((event) => event.method === method)?.params;
  return {
    windowName: params('Page.windowOpen')?.windowName,
    title: info.result?.targetInfo.title,
    frameName: params('Page.frameNavigated')?.frame.name,
    suggestedFilename: params('Page.downloadWillBegin')?.suggestedFilename,
  };
}

for (const [shape, carrier] of [
  ['prefixed', (host) => `._${host}/report%22copy`],
  ['encoded', (host) => encodeURIComponent(`._${host}/report copy`)],
  ['twice encoded', (host) => encodeURIComponent(encodeURIComponent(`._${host}/report copy`))],
]) {
  for (const [index, host] of guarded.entries()) {
    test(`${shape} bare-host carriers: blank ${host}, keep ${controls[index]}`, async (t) => {
      for (const [name, expected] of [
        [controls[index], carrier(controls[index])],
        [host, ''],
      ]) {
        assert.deepEqual(await carriers(t, carrier(name)), {
          windowName: expected,
          title: expected,
          frameName: expected,
          suggestedFilename: expected,
        });
      }
    });
  }
}

test('an ordinary page can name Seven in a title, window, frame or filename', async (t) => {
  for (const value of ['seven.sliccy.ai', 'seven.sliccy.ai - Google Search']) {
    assert.deepEqual(await carriers(t, value), {
      windowName: value,
      title: value,
      frameName: value,
      suggestedFilename: value,
    });
  }
});

test('page zones and their cookie domains do not become credential hosts', () => {
  const page = protection(own);
  const credential = credentials();
  assert.equal(page.url('https://seven.sliccy.ai/'), true);
  assert.equal(page.url('https://sliccy.ai/'), false);
  for (const domain of ['sliccy.ai', '.sliccy.ai']) {
    assert.equal(page.cookieDomain(domain), true);
    assert.equal(credential.cookieDomain(domain), false);
  }
  assert.equal(credential.url('https://seven.sliccy.ai/'), false);
  assert.equal(credential.url('https://ims-na1.adobelogin.com/'), true);
});
