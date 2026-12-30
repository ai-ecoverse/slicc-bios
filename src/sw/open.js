export const WAITS = [6000, 12000, 35000];

export async function untilOpen(
  open,
  {
    waits = WAITS,
    again = () => {},
    sleep = (ms) => new Promise((done) => setTimeout(done, ms)),
  } = {}
) {
  for (const [at, wait] of waits.entries()) {
    if (at) again(at);
    open();
    await sleep(wait);
  }
  const all = waits.reduce((sum, wait) => sum + wait, 0);
  throw new Error(
    `the browser didn’t open SLICC within ${Math.round(all / 1000)} s, although the page asked ${waits.length} times`
  );
}
