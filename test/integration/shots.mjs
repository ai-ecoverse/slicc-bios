import { writeFile } from 'node:fs/promises';

const reveal = (selector) => {
  const deep = (root) => {
    const found = root.querySelector(selector);
    if (found) return found;
    for (const element of root.querySelectorAll('*')) {
      const inner = element.shadowRoot && deep(element.shadowRoot);
      if (inner) return inner;
    }
    return null;
  };
  deep(document)?.scrollIntoView({ block: 'start' });
};

const SETTLE = 10000;
const QUIET = 300;

const painted = async (quiet) => {
  const images = [];
  const roots = [];
  const walk = (root, host) => {
    roots.push([host, root.innerHTML]);
    for (const element of root.querySelectorAll('*')) {
      if (element instanceof HTMLImageElement) images.push(element);
      if (element.shadowRoot) walk(element.shadowRoot, element.localName);
    }
  };
  await document.fonts.ready;
  await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  walk(document, 'document');
  const loading = images
    .filter((image) => !image.complete && image.loading !== 'lazy')
    .map((image) => image.currentSrc || image.src);
  await Promise.all(
    images
      .filter((image) => image.complete && image.naturalWidth > 0)
      .map((image) => image.decode().catch(() => {}))
  );
  const moving = document
    .getAnimations()
    .filter(
      (animation) =>
        animation.playState === 'running' &&
        Number.isFinite(animation.effect?.getComputedTiming().endTime)
    )
    .map(
      (animation) =>
        animation.animationName ?? animation.transitionProperty ?? (animation.id || 'animation')
    );
  const last = window.sliccShotSeen;
  const now = performance.now();
  const changed =
    !last || last.roots.length !== roots.length
      ? 'document'
      : roots.find(([, html], i) => html !== last.roots[i][1])?.[0];
  const since = changed ? now : last.since;
  window.sliccShotSeen = {
    fonts: document.fonts.status,
    loading,
    moving,
    roots,
    since,
    changed: changed ?? last.changed,
  };
  return (
    document.fonts.status === 'loaded' && !loading.length && !moving.length && now - since >= quiet
  );
};

async function settle(page, file) {
  await page.evaluate(() => {
    window.sliccShotSeen = null;
  });
  await page.within(SETTLE, painted, QUIET).catch(async (error) => {
    const seen = await page
      .evaluate(() => {
        const { fonts, loading, moving, changed } = window.sliccShotSeen ?? {};
        return { fonts, loading, moving, changed };
      })
      .catch(() => null);
    throw new Error(
      `${file}: no settled frame to capture within ${SETTLE} ms: fonts ${seen?.fonts ?? 'unknown'}, images still loading ${JSON.stringify(seen?.loading ?? [])}, animations running ${JSON.stringify(seen?.moving ?? [])}, the DOM last changed in ${seen?.changed ?? 'unknown'}, ${QUIET} ms without a change needed`,
      { cause: error }
    );
  });
}

const desktop = (on) => {
  const real = window.sliccRealMatchMedia ?? window.matchMedia.bind(window);
  window.sliccRealMatchMedia = real;
  if (!on) {
    window.matchMedia = real;
    return;
  }
  const wanted = { pointer: 'fine', 'any-pointer': 'fine', hover: 'hover', 'any-hover': 'hover' };
  window.matchMedia = (query) => {
    const list = real(query);
    const found = query.trim().match(/^\((any-pointer|pointer|any-hover|hover):\s*([a-z]+)\)$/);
    if (found) Object.defineProperty(list, 'matches', { value: wanted[found[1]] === found[2] });
    return list;
  };
};

export async function shoot(page, name, { show, target, before } = {}) {
  const app = (fn, arg) =>
    page.evaluate(
      new Function('arg', `return (${fn})(document.querySelector('slicc-app'), arg)`),
      arg
    );
  const capture = async (file, clip) => {
    await settle(page, file);
    if (before) await page.evaluate(before);
    if (target)
      await page.evaluate(new Function('selector', `return (${reveal})(selector)`), target);
    await settle(page, file);
    const { data } = await page.send('Page.captureScreenshot', {
      format: 'png',
      ...(clip ? { clip } : {}),
    });
    await writeFile(new URL(file, page.dir), Buffer.from(data, 'base64'));
  };
  const theme = (wanted) =>
    app((el, wanted) => {
      if (el.color !== wanted) el.toggleColor();
    }, wanted);
  await page.evaluate(desktop, true);
  await page.send('Emulation.setDeviceMetricsOverride', {
    width: 1280,
    height: 800,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await page.until(() => document.querySelector('slicc-app').screen === 'desktop');
  if (show) await app((el, id) => el.show(id), show);
  for (const color of ['light', 'dark']) {
    await theme(color);
    await capture(`${name}-${color}-1280.png`);
  }
  await theme('light');
  await page.send('Emulation.setDeviceMetricsOverride', {
    width: 420,
    height: 800,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await page.until(() => document.querySelector('slicc-app').screen === 'phone');
  if (show) await app((el, id) => el.show(id), show);
  await capture(`${name}-light-420.png`, { x: 0, y: 0, width: 420, height: 800, scale: 1 });
  await page.send('Emulation.clearDeviceMetricsOverride');
  await page.evaluate(desktop, false);
  await page.until(() => document.querySelector('slicc-app').screen === 'desktop');
}
