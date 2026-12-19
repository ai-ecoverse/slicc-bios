import assert from 'node:assert/strict';
import { fakeBrowser, flush } from './guard-fake.mjs';

export const TOP = 'https://echo.sliccy.ai/framed?n=mixed';
export const VAULT_FRAME = 'https://vault.sliccy.ai/blank?n=secret';
export const SEVEN_FRAME = 'https://seven.sliccy.ai/blank?n=secret';
export const SIGN_IN_FRAME =
  'https://ims-na1.adobelogin.com/ims/authorize/v2?client_id=sliccy&redirect_uri=https%3A%2F%2Fwww.sliccy.ai%2Fauth%2Fcallback';
export const VIEWPORT = {
  width: 800,
  height: 600,
  deviceScaleFactor: 1,
  scrollOffsetX: 0,
  scrollOffsetY: 0,
  offsetTop: 0,
};
export const CAST = {
  deviceWidth: 800,
  deviceHeight: 600,
  pageScaleFactor: 1,
  offsetTop: 0,
  scrollOffsetX: 0,
  scrollOffsetY: 0,
};
const origin = (url) => new URL(url).origin;
const box = (x, y, width = 96, height = 64) => ({
  x,
  y,
  width,
  height,
  left: 0,
  top: 0,
  flat: true,
});

export function mixedBrowser(t, { child = VAULT_FRAME, frames = [], route, protect } = {}) {
  const browser = fakeBrowser(t, { route, protect });
  browser.page('top', TOP, {
    frames: [
      { id: 'top', url: TOP, securityOrigin: origin(TOP), loaderId: 'top-1' },
      ...(child
        ? [
            {
              id: 'child',
              parentId: 'top',
              url: child,
              securityOrigin: origin(child),
              loaderId: 'child-1',
            },
          ]
        : []),
      ...frames,
    ],
  });
  const scene = {
    owners: { child: 11 },
    boxes: { 11: box(32, 32) },
    hits: [],
    focus: { backendNodeId: 5, nodeType: 1, nodeName: 'BODY' },
    view: VIEWPORT,
    visual: {
      offsetX: 0,
      offsetY: 0,
      pageX: 0,
      pageY: 0,
      clientWidth: 800,
      clientHeight: 600,
      scale: 1,
    },
    shot: 'cmF3LXBpeGVscw==',
  };
  let worlds = 0;
  const set = (method, reply) => browser.replies.set(method, reply);
  set('Page.createIsolatedWorld', () => ({ executionContextId: 900 + ++worlds }));
  set('Runtime.evaluate', ({ expression = '' }) => {
    if (expression.startsWith('({width:innerWidth'))
      return { result: { type: 'object', value: scene.view } };
    if (expression.includes('activeElement'))
      return { result: { type: 'object', subtype: 'node', objectId: 'focused' } };
    return { result: { type: 'string', value: 'ordinary content' } };
  });
  set('Page.getLayoutMetrics', () => ({ cssVisualViewport: scene.visual }));
  set('DOM.getFrameOwner', ({ frameId }) =>
    scene.owners[frameId]
      ? { backendNodeId: scene.owners[frameId] }
      : { error: { message: 'No frame' } }
  );
  set('DOM.resolveNode', ({ backendNodeId }) => ({
    object: { objectId: `node-${backendNodeId}` },
  }));
  set('Runtime.callFunctionOn', ({ objectId }) => {
    const found = scene.boxes[objectId.slice('node-'.length)];
    return found ? { result: { type: 'object', value: found } } : { error: { message: 'gone' } };
  });
  set('DOM.getNodeForLocation', ({ x, y }) => {
    const hit = scene.hits.find(
      (h) => x >= h.x && x < h.x + h.width && y >= h.y && y < h.y + h.height
    );
    return hit
      ? { backendNodeId: hit.backendNodeId, frameId: hit.frameId }
      : { backendNodeId: 5, frameId: 'top' };
  });
  set('DOM.describeNode', () => ({ node: scene.focus }));
  set('Page.captureScreenshot', () => ({ data: scene.shot }));
  set('Page.printToPDF', () => ({ data: 'JVBERi0=' }));
  set('Page.captureSnapshot', () => ({ data: 'mhtml' }));
  return Object.assign(browser, { scene });
}

export function canvas(t) {
  const fills = [];
  globalThis.createImageBitmap = async () => ({ width: 800, height: 600 });
  globalThis.OffscreenCanvas = class {
    getContext() {
      return { drawImage() {}, fillRect: (...rect) => fills.push(rect), fillStyle: '' };
    }
    async convertToBlob({ type, quality }) {
      return new Blob([JSON.stringify({ type, quality, fills })]);
    }
  };
  t.after(() => {
    delete globalThis.createImageBitmap;
    delete globalThis.OffscreenCanvas;
  });
  return fills;
}

export const painted = (data) => JSON.parse(Buffer.from(data, 'base64').toString('utf8'));

export async function settled(browser, rounds = 6) {
  for (let i = 0; i < rounds; i += 1) await flush();
  return browser;
}

export function emitted(browser, sessionId, method, params) {
  browser.emit({ method, sessionId, params });
  return settled(browser);
}

export function context(id, frameId, origin, { isDefault = true, name = '' } = {}) {
  return {
    context: {
      id,
      uniqueId: `u-${id}`,
      origin,
      name,
      auxData: { isDefault, type: isDefault ? 'default' : 'isolated', frameId },
    },
  };
}

export function delivered(browser, method, since) {
  return browser.events(method, since).map((m) => m.params);
}

export function noneDelivered(browser, method, since, label) {
  assert.deepEqual(
    browser.events(method, since),
    [],
    `${label ?? method} never reaches the client`
  );
}
