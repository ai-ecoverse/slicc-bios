import { launch } from './chrome.mjs';

export const TITLE = 'Capture target';

let chrome = null;

export async function freshChrome(t) {
  const own = await launch({
    persistent: true,
    args: [`--auto-select-desktop-capture-source=${TITLE}`],
  });
  chrome = own;
  const page = await own.page(t).catch(async (error) => {
    await own.close();
    throw error;
  });
  t.after(() => own.close());
  return page;
}

export const helpers = `
  window.findConfirm = () => {
    const walk = (root) => {
      for (const element of root.querySelectorAll('*')) {
        if (element.localName === 'slicc-confirm') return element;
        const inner = element.shadowRoot && walk(element.shadowRoot);
        if (inner) return inner;
      }
      return null;
    };
    return walk(document);
  };
  window.copied = [];
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: {
      readText: async () => '',
      writeText: async () => {},
      write: async (items) => {
        for (const item of items)
          for (const type of item.types) {
            const blob = await item.getType(type);
            const head = [...new Uint8Array(await blob.slice(0, 4).arrayBuffer())];
            window.copied.push({ type, size: blob.size, head });
          }
      },
    },
  });
`;

export const NAMED =
  "<script>navigator.mediaDevices.setCaptureHandleConfig({ handle: 'capture-target', exposeOrigin: true, permittedOrigins: ['*'] });</script>";

let targets = 0;

export async function target(then = NAMED) {
  const html = `<!doctype html><title>loading</title>${then}<script>document.title = ${JSON.stringify(TITLE)};</script><body style="margin:0;background:#0a6"><h1>dummy</h1>`;
  const path = `/capture-target-${(targets += 1)}.html`;
  chrome.overrides.set(path, html);
  const url = new URL(path, chrome.url);
  url.hostname = 'localhost';
  const { targetId } = await chrome.cdp.send('Target.createTarget', {
    url: url.href,
    background: true,
  });
  const deadline = Date.now() + 30000;
  for (;;) {
    const { targetInfos } = await chrome.cdp.send('Target.getTargets');
    const seen = targetInfos.find((info) => info.targetId === targetId);
    if (seen?.title === TITLE) break;
    if (Date.now() > deadline)
      throw new Error(
        `the dummy tab ${url.href} never set its title to ${JSON.stringify(TITLE)} (${seen ? `last title: ${JSON.stringify(seen.title)}` : 'the target is gone'})`
      );
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return () => chrome.cdp.send('Target.closeTarget', { targetId });
}

export async function press(page, which) {
  await page.until(
    (which) => !!window.findConfirm()?.shadowRoot?.querySelector(`[data-${which}]`),
    which
  );
  const { x, y } = await page.evaluate((which) => {
    const box = window
      .findConfirm()
      .shadowRoot.querySelector(`[data-${which}]`)
      .getBoundingClientRect();
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  }, which);
  for (const type of ['mousePressed', 'mouseReleased']) {
    await page.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 });
  }
}

export const videoDevices = `
  window.displayOpened = [];
  window.displayStopped = 0;
  window.displayTracks = [];
  window.micOpened = [];
  window.prompted = 0;
  const showModal = HTMLDialogElement.prototype.showModal;
  HTMLDialogElement.prototype.showModal = function (...args) {
    if (this.getRootNode()?.host?.localName === 'slicc-confirm') window.prompted += 1;
    return showModal.apply(this, args);
  };
  Object.defineProperty(navigator.mediaDevices, 'getDisplayMedia', {
    configurable: true,
    value: async (constraints) => {
      window.displayOpened.push(constraints);
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 64;
      const context = canvas.getContext('2d');
      const paint = () => {
        context.fillStyle = '#0a6';
        context.fillRect(0, 0, 64, 64);
      };
      paint();
      const stream = canvas.captureStream(10);
      const [track] = stream.getVideoTracks();
      window.displayTracks.push(...stream.getTracks());
      const timer = setInterval(paint, 50);
      const stop = track.stop.bind(track);
      track.stop = () => {
        window.displayStopped += 1;
        clearInterval(timer);
        stop();
      };
      track.getCaptureHandle = () => ({ handle: 'ordinary', origin: 'https://example.test' });
      return stream;
    },
  });
  Object.defineProperty(navigator.mediaDevices, 'getUserMedia', {
    configurable: true,
    value: async (constraints) => {
      window.micOpened.push(constraints);
      throw new DOMException('denied by the test', 'NotAllowedError');
    },
  });
`;
