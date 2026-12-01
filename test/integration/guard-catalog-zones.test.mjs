import assert from 'node:assert/strict';
import { test } from 'node:test';
import { guarded, zoneProtocol } from './guard-catalog-zones-fixture.mjs';
import { flush, ordinary } from './guard-state-fixture.mjs';

const controls = ['echo.sliccy.ai', 'a.b.sliccy.ai', 'sliccy.ai'];

async function carriers(t, value) {
  const wire = zoneProtocol(t);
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
