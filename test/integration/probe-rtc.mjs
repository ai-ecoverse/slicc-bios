import { test } from 'node:test';
import { launch } from './chrome.mjs';

async function connects(count, budget) {
  const out = [];
  for (let i = 0; i < count; i++) {
    const [a, b] = [new RTCPeerConnection(), new RTCPeerConnection()];
    const kinds = new Set();
    for (const [from, to] of [
      [a, b],
      [b, a],
    ])
      from.onicecandidate = ({ candidate }) => {
        if (!candidate) return;
        kinds.add(/\.local$/.test(candidate.address) ? 'mdns' : 'address');
        void to.addIceCandidate(candidate).catch((error) => kinds.add(error.message));
      };
    const channel = a.createDataChannel('x');
    const started = performance.now();
    const opened = new Promise((resolve) => {
      channel.onopen = () => resolve(Math.round(performance.now() - started));
    });
    await a.setLocalDescription();
    await b.setRemoteDescription(a.localDescription);
    await b.setLocalDescription();
    await a.setRemoteDescription(b.localDescription);
    const late = new Promise((resolve) => setTimeout(resolve, budget, null));
    const took = await Promise.race([opened, late]);
    out.push({ took, kinds: [...kinds], ice: a.iceConnectionState, state: a.connectionState });
    a.close();
    b.close();
  }
  return out;
}

export function probe(round) {
  for (const [name, args] of [
    ['mdns', []],
    ['addresses', ['--disable-features=WebRtcHideLocalIpsWithMdns']],
  ])
    test(`local WebRTC with ${name}, ${round}`, { timeout: 14 * 60 * 1000 }, async (t) => {
      const chrome = await launch({ tools: false, args });
      t.after(() => chrome.close());
      const page = await chrome.page(t);
      chrome.overrides.set('/rtc.html', '<!doctype html><title>rtc</title>');
      await page.goto('/rtc.html');
      const seen = [];
      for (let i = 0; i < 20; i++) seen.push(...(await page.evaluate(connects, 10, 5000)));
      const times = seen.map(({ took }) => took ?? Infinity).sort((x, y) => x - y);
      const at = (part) => times[Math.floor(part * (times.length - 1))];
      console.log(
        `probe-rtc: ${JSON.stringify({ name, round, n: times.length, median: at(0.5), p90: at(0.9), p99: at(0.99), max: String(times.at(-1)), over1s: times.filter((ms) => ms > 1000).length, never: seen.filter(({ took }) => took === null).slice(0, 3), kinds: [...new Set(seen.flatMap(({ kinds }) => kinds))] })}`
      );
    });
}
