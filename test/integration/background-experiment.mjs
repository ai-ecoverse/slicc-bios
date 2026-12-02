import { createServer } from 'node:http';
import { setTimeout as pause } from 'node:timers/promises';
import { launch } from './chrome.mjs';

const stand = createServer((req, res) => {
  res.writeHead(200, { 'content-type': 'text/html' });
  res.end('<!doctype html><title>PLAIN-MARK</title><h1>Plain</h1>');
});
await new Promise((resolve) => stand.listen(0, '127.0.0.1', resolve));
const url = `http://localhost:${stand.address().port}/plain`;
const chrome = await launch();
const send = chrome.cdp.send;
const rect = { x: 0, y: 0, width: 0, height: 0 };
const transparent = { r: 0, g: 0, b: 0, a: 0 };
const variants = {
  control: async () => {},
  layout: (call) => call('Page.getLayoutMetrics'),
  focus: (call) => call('Emulation.setFocusEmulationEnabled', { enabled: true }),
  active: (call) => call('Page.setWebLifecycleState', { state: 'active' }),
  raf: (call) =>
    call('Runtime.evaluate', {
      expression: 'requestAnimationFrame(() => requestAnimationFrame(() => {}))',
    }),
  layers: async (call) => {
    await call('LayerTree.enable');
    await call('LayerTree.disable');
  },
  hinge: async (call) => {
    await call('Overlay.setShowHinge', { hingeConfig: { rect, contentColor: transparent } });
    await call('Overlay.setShowHinge');
  },
  rect: async (call) => {
    await call('Overlay.highlightRect', { ...rect, color: transparent });
    await call('Overlay.hideHighlight');
  },
};
async function once(name) {
  const { targetId } = await send('Target.createTarget', { url: 'about:blank', background: true });
  try {
    const attach = async () =>
      (await send('Target.attachToTarget', { targetId, flatten: true })).sessionId;
    const own = await attach();
    const client = await attach();
    const call = (method, params) => send(method, params, own, 3000);
    await call('Page.enable');
    await call('Emulation.setFocusEmulationEnabled', { enabled: true });
    await send('Page.enable', {}, client);
    await send('Page.navigate', { url }, client);
    await send(
      'Runtime.evaluate',
      { expression: 'new Promise(resolve => setTimeout(resolve, 2200))', awaitPromise: true },
      client
    );
    const start = Date.now();
    let done = false;
    const shot = send('Page.captureScreenshot', { format: 'png' }, client, 5500)
      .then(
        () => Date.now() - start,
        () => 'stalled'
      )
      .finally(() => {
        done = true;
      });
    await pause(700);
    if (!done) await variants[name](call);
    return await shot;
  } finally {
    await send('Target.closeTarget', { targetId });
  }
}
try {
  console.log('BROWSER', await send('Browser.getVersion'));
  await send('Target.createTarget', { url });
  for (let round = 0; round < 4; round += 1) {
    for (const name of Object.keys(variants)) {
      console.log('NUDGE', name, round, await once(name).catch((error) => error.message));
    }
  }
} finally {
  stand.close();
  await chrome.close();
}
