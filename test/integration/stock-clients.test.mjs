import { test } from 'node:test';
import {
  answers,
  bridge,
  chromeShots,
  hits,
  holds,
  pending,
  playwright,
  puppeteerFlow,
  SEVEN,
  SLICC_VERSION,
  snapshots,
  unguarded,
  until,
  VAULT,
  VAULT_COOKIE,
  VAULT_ORIGIN,
} from './stock-clients-fixture.mjs';

const STOCK_CLI_MIN = '1.64.0';

const parts = (version) => version.split('.').map(Number);

const cliAtLeast = (version, min) => {
  const a = parts(version);
  const b = parts(min);
  for (let i = 0; i < Math.max(a.length, b.length); i += 1) {
    const left = a[i] ?? 0;
    const right = b[i] ?? 0;
    if (left > right) return true;
    if (left < right) return false;
  }
  return true;
};

async function vaultOpen(t, ws, route) {
  const { send, close } = await unguarded(ws);
  const opened = [];
  t.after(async () => {
    for (const targetId of opened) await send('Target.closeTarget', { targetId }).catch(() => {});
    close();
  });
  await send('Storage.setCookies', {
    cookies: [{ name: VAULT_COOKIE, value: 'v', url: VAULT }],
  });
  const vaultUrl = `${VAULT_ORIGIN}/page?route=${encodeURIComponent(route)}`;
  const vaultHit = `vault.sliccy.ai/page?route=${route}`;
  const { targetId: vaultId } = await send('Target.createTarget', {
    url: vaultUrl,
    background: true,
  });
  opened.push(vaultId);
  await until('the vault page', () => hits.has(vaultHit));
  const { targetId: sevenId } = await send('Target.createTarget', {
    url: SEVEN,
    background: true,
  });
  opened.push(sevenId);
  const sevenOrigin = new URL(SEVEN).origin;
  const last = {
    route,
    sevenId,
    sevenOrigin,
    SEVEN,
    targets: [],
    url: null,
    readyState: null,
    origin: null,
    href: null,
    app: null,
    probeError: null,
  };
  const loaded = await until(
    'seven loaded',
    async () => {
      const { targetInfos } = await send('Target.getTargets', {});
      last.targets = targetInfos.map((info) => ({
        type: info.type,
        url: info.url,
        attached: info.attached,
        targetId: info.targetId,
      }));
      const info = targetInfos.find(
        (item) =>
          item.type === 'page' && item.targetId === sevenId && item.url.startsWith(sevenOrigin)
      );
      if (!info) {
        last.url = null;
        last.readyState = null;
        last.origin = null;
        last.href = null;
        last.app = null;
        last.probeError = null;
        return null;
      }
      last.url = info.url;
      try {
        const { sessionId } = await send('Target.attachToTarget', {
          targetId: sevenId,
          flatten: true,
        });
        try {
          await send('Runtime.enable', {}, sessionId);
          const { result } = await send(
            'Runtime.evaluate',
            {
              expression:
                '({ readyState: document.readyState, origin: location.origin, href: location.href, app: Boolean(document.querySelector("slicc-app")) })',
              returnByValue: true,
            },
            sessionId
          );
          const value = result?.value;
          last.readyState = value?.readyState ?? null;
          last.origin = value?.origin ?? null;
          last.href = value?.href ?? null;
          last.app = value?.app ?? null;
          last.probeError = null;
        } finally {
          await send('Target.detachFromTarget', { sessionId }).catch(() => {});
        }
      } catch (error) {
        last.probeError = error?.message ?? String(error);
        last.readyState = null;
        last.origin = null;
        last.href = null;
        last.app = null;
      }
      return info;
    },
    () => {
      console.log(`STOCK-SEVEN-TIMEOUT ${JSON.stringify(last)}`);
    }
  );
  console.log(
    `STOCK-SEVEN ${JSON.stringify({
      route,
      targetId: sevenId,
      url: loaded.url,
      targets: last.targets,
    })}`
  );
}

for (const route of ['devtools', 'extension', 'link'])
  test(`stock Playwright and Puppeteer drive an ordinary page through the guard on the ${route} route, and stay out of seven and the vault`, {
    timeout: 10 * 60 * 1000,
    skip:
      route === 'link' && !cliAtLeast(SLICC_VERSION, STOCK_CLI_MIN)
        ? `the link route needs @ai-ecoverse/slicc ${STOCK_CLI_MIN} or later (pinned ${SLICC_VERSION})`
        : false,
  }, async (t) => {
    const opened = await bridge(t, route);
    await vaultOpen(t, opened.driven, route);
    const endpoint = opened.endpoint;
    t.after(() => {
      const unanswered = [...pending.values()].map(
        (asked) => `${asked.by} unanswered ${asked.method}: ${Date.now() - asked.at} ms`
      );
      pending.clear();
      console.log(`STOCK-HOLDS ${route} ${JSON.stringify(holds.splice(0))}`);
      console.log(
        `STOCK-ANSWERS ${route} ${JSON.stringify([...answers.splice(0), ...unanswered])}`
      );
    });
    await t.test('Playwright', () => playwright(route, endpoint));
    await t.test('Puppeteer', () => puppeteerFlow(route, endpoint));
    const wired = await opened.wire();
    for (const [name, lines] of chromeShots)
      console.log(`STOCK-CHROME ${route} at ${name}\n${lines.join('\n')}`);
    chromeShots.clear();
    console.log(`STOCK-WIRE ${route} ${JSON.stringify({ unanswered: wired.unanswered })}`);
    for (const [method, lines] of snapshots)
      console.log(`STOCK-TRAFFIC ${route} before ${method}\n${lines.join('\n')}`);
    snapshots.clear();
  });
