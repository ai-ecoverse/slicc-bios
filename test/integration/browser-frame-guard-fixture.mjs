export const PROTECTED = [
  'https://protected.invalid/secret',
  'https://seven.sliccy.ai/',
  'https://signin.invalid/authorize?client_id=experience-catalyst-prod',
];

export async function flush(t, ms = 0) {
  t.mock.timers.tick(ms);
  await new Promise((resolve) => setImmediate(resolve));
}

export function framesOf(browser) {
  const seen = [];
  browser.port.on('frame', (frame) => seen.push(frame));
  return seen;
}

export function counts(calls) {
  const of = (method) => calls.filter((call) => call.method === method).length;
  return {
    info: of('Target.getTargetInfo'),
    shot: of('Page.captureScreenshot'),
    snap: of('DOMSnapshot.captureSnapshot'),
    metrics: of('Page.getLayoutMetrics'),
  };
}
