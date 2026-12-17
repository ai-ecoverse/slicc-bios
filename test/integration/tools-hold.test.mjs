import { after, test } from 'node:test';
import { agentUp, ready, toolsSettled } from './bios.mjs';
import { launch } from './chrome.mjs';

const chrome = await launch({ agent: true, intercept: [], timeout: 120000 });
const bare = await launch({ intercept: [], timeout: 120000 });
after(() => Promise.all([chrome.close(), bare.close()]));

async function run(t, browser, held, label, agent) {
  const page = await browser.page(t);
  if (!held) await page.init('() => { globalThis.sliccDiagHold = false; }');
  const start = Date.now();
  const at = () => `${((Date.now() - start) / 1000).toFixed(1)} s`;
  await page.goto('/');
  await ready(page, undefined, { tools: false });
  const prompt = at();
  let up = 'no agent';
  if (agent) {
    await agentUp(page, { label: `agent (${label})` });
    up = at();
  }
  const installing = await page.evaluate(
    () =>
      document
        .querySelector('slicc-app')
        .model.updates.packages()
        .filter((row) => row.id.startsWith('tools:') && row.state === 'installing').length
  );
  await toolsSettled(page);
  const settled = at();
  const version = await page.evaluate(
    () =>
      document
        .querySelector('slicc-app')
        .model.updates.list()
        .find((one) => one.id === 'agent')?.to ?? null
  );
  console.log(
    `hold ${label}: prompt ${prompt}, agent up ${up} (agent ${version ?? 'none'}), ${installing} tools installing when it was up, tools settled ${settled}`
  );
}

for (const held of [true, false])
  for (const round of [1, 2, 3])
    test(
      `agent and tools, round two ${held ? 'held' : 'not held'}, run ${round}`,
      {
        timeout: 20 * 60 * 1000,
      },
      (t) => run(t, chrome, held, `${held ? 'held' : 'not held'} ${round}`, true)
    );

for (const held of [true, false])
  for (const round of [1, 2])
    test(
      `no agent, round two ${held ? 'held' : 'not held'}, run ${round}`,
      {
        timeout: 20 * 60 * 1000,
      },
      (t) => run(t, bare, held, `no agent ${held ? 'held' : 'not held'} ${round}`, false)
    );
