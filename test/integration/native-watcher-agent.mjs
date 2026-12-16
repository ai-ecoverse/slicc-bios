import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { within } from './remote-cdp-waits.mjs';

const name = 'watcher-model-list';
const model = 'local/watcher-fixture';

async function step(label, run, ms) {
  try {
    return await within(run(), ms, label);
  } catch {
    throw new Error(`setup-inconclusive: ${label}`);
  }
}

export function agentFacts(stage) {
  const model = document.querySelector('slicc-app')?.model;
  const row = model?.updates?.list?.().find((item) => item.id === 'agent');
  const states = [
    'queued',
    'checking',
    'downloading',
    'linking',
    'starting',
    'installed',
    'current',
    'ready',
    'failed',
  ];
  const accounts = model?.settings?.accounts?.();
  const offered = model?.settings?.providers?.();
  const local = Array.isArray(offered) && offered.find((p) => p.id === 'local');
  const facts = {
    agentRow: row ? (states.includes(row.state) ? row.state : 'unknown') : 'no-row',
    rowFromPinned: row?.from === '10.1.2',
    updatesReady: model?.updates?.ready?.() === true,
    accountsPresent: Array.isArray(accounts) && accounts.length > 0,
    registryNonempty: Array.isArray(offered) && offered.length > 0,
    localOffered: Boolean(local),
    localFields: local?.auth === 'fields',
    localKeyOptional: local?.keyOptional === true,
  };
  if (!stage) return facts;
  if (facts.agentRow === 'failed') return 'install-failed';
  if (!facts.updatesReady || !facts.accountsPresent) return false;
  if (stage === 'attachment') return 'attached';
  if (!facts.registryNonempty) return false;
  return facts.localOffered && facts.localFields && facts.localKeyOptional
    ? 'available'
    : 'option-mismatch';
}

const AGENT_BUDGET = 25 * 60 * 1000;
const AGENT_STALL = 5 * 60 * 1000;

function agentState(seen) {
  const model = document.querySelector('slicc-app')?.model;
  const row = model?.updates?.list?.().find((item) => item.id === 'agent');
  const progress = row?.progress;
  const accounts = model?.settings?.accounts?.();
  const facts = {
    row: row?.state ?? 'no-row',
    progress: progress ? `${progress.phase} ${progress.done}/${progress.total}` : null,
    ready: model?.updates?.ready?.() === true,
    attached: Array.isArray(accounts) && accounts.length > 0,
  };
  const now = JSON.stringify(facts);
  if (seen === undefined) return now;
  const settled = facts.row === 'failed' || (facts.ready && facts.attached);
  return now !== seen || settled ? now : false;
}

async function awaitAttachment(page, diagnostic) {
  const start = Date.now();
  let seen = await within(page.evaluate(agentState), 5000, 'agent state').catch(() => 'unknown');
  for (;;) {
    const { row, ready, attached } = JSON.parse(seen === 'unknown' ? '{}' : seen);
    diagnostic(`agent attachment after ${Math.round((Date.now() - start) / 1000)} s: ${seen}`);
    if (row === 'failed') throw new Error('setup-inconclusive: agent install failed');
    if (ready && attached) return seen;
    const left = AGENT_BUDGET - (Date.now() - start);
    if (left <= 0) throw new Error(`setup-inconclusive: agent attachment not observed in ${seen}`);
    const next = await page
      .waitForFunction(agentState, seen, { timeout: Math.min(AGENT_STALL, left) })
      .then(async (handle) => {
        try {
          return await handle.jsonValue();
        } finally {
          await handle.dispose();
        }
      })
      .catch(() => null);
    if (next === null) throw new Error(`setup-inconclusive: agent attachment stalled in ${seen}`);
    seen = next;
  }
}

async function awaitAgent(page, diagnostic) {
  diagnostic(`agent attachment: ${await awaitAttachment(page, diagnostic)}`);
  const result = await page
    .waitForFunction(agentFacts, 'catalog', { timeout: 180000 })
    .then(async (handle) => {
      try {
        return await handle.jsonValue();
      } finally {
        await handle.dispose();
      }
    })
    .catch(() => null);
  const facts = await within(page.evaluate(agentFacts), 1000, 'agent facts').catch(() => null);
  diagnostic(`agent catalog: ${facts ? JSON.stringify(facts) : 'unknown'}`);
  if (result !== 'available')
    throw new Error(`setup-inconclusive: agent catalog ${result ?? 'not observed'}`);
}

function selectedFixtureModel(id) {
  const { agent, settings } = document.querySelector('slicc-app').model;
  const server = globalThis.fixtureModel;
  return Boolean(
    server?.listed &&
      !server.ended &&
      !server.unexpected &&
      settings?.accounts?.().some((a) => a.id === 'local' && a.status === 'connected') &&
      settings?.models?.().some((m) => m.id === id) &&
      agent?.list?.().some((row) => row.id === agent.active() && row.model === id)
  );
}

export async function requireWatcherAgent(page, diagnostic) {
  const facts = await within(page.evaluate(agentFacts), 1000, 'agent facts').catch(() => null);
  const selected = await within(
    page.evaluate(selectedFixtureModel, model),
    1000,
    'selected fixture model'
  ).catch(() => false);
  diagnostic(
    `after native attach: agent ${facts ? JSON.stringify(facts) : 'unknown'}; selectedFixtureModel=${selected}`
  );
  if (
    facts?.agentRow === 'failed' ||
    !facts?.updatesReady ||
    !facts.accountsPresent ||
    !facts.localFields ||
    !facts.localKeyOptional ||
    !selected
  )
    throw new Error(
      'setup-inconclusive: agent attachment or selected model not confirmed after native attach'
    );
}

export async function watcherAgent(page, cleanup, diagnostic) {
  const source = await readFile(
    new URL('./fixtures/watcher-model-list.mjs', import.meta.url),
    'utf8'
  );
  await awaitAgent(page, diagnostic);
  await step(
    'model-list fixture registration',
    () =>
      page.evaluate(
        async ({ name, source }) => {
          const client = await globalThis.sliccKernelClient();
          globalThis.fixtureModel = {
            client,
            listening: 0,
            listed: false,
            unexpected: false,
            ended: false,
          };
          const dir = `/opt/user/node_modules/${name}`;
          await client.fs.mkdir(dir);
          await client.fs.writeFile(`${dir}/server.mjs`, source);
          await client.fs.writeFile(
            `${dir}/package.json`,
            JSON.stringify({
              name,
              version: '1.0.0',
              slicc: { commands: { [name]: { abi: 'js', module: 'server.mjs' } } },
            })
          );
        },
        { name, source }
      ),
    15000
  );
  cleanup(async () => {
    const unexpected = await page.evaluate(async () => {
      const server = globalThis.fixtureModel;
      await server.client.close({ kill: true });
      return server.unexpected;
    });
    assert.equal(unexpected, false, 'no inference or other request to the fixture provider');
  });
  await step(
    'model-list command not installed',
    () =>
      page.waitForFunction(
        async (cmd) => (await globalThis.fixtureModel.client.run([cmd, 'check'])).status === 0,
        name,
        { timeout: 30000, polling: 250 }
      ),
    31000
  );
  await step(
    'model-list listener did not start',
    async () => {
      await page.evaluate(async (cmd) => {
        const server = globalThis.fixtureModel;
        let pending = '';
        const process = await server.client.spawn([cmd, 'serve'], {
          onStdout(bytes) {
            const lines = (pending + new TextDecoder().decode(bytes)).split('\n');
            pending = lines.pop();
            for (const line of lines) {
              if (/^listening [0-9]{1,5}$/.test(line)) server.listening = Number(line.slice(10));
              else if (line === 'listed') server.listed = true;
              else server.unexpected = true;
            }
          },
        });
        void process.ended.then(() => {
          server.ended = true;
        });
      }, name);
      await page.waitForFunction(
        () => globalThis.fixtureModel.listening || globalThis.fixtureModel.ended,
        null,
        { timeout: 15000 }
      );
      const safe = await page.evaluate(() => {
        const { listening, ended } = globalThis.fixtureModel;
        return (
          !ended && listening > 1023 && listening <= 65535 && (listening < 9222 || listening > 9229)
        );
      });
      assert.ok(safe);
    },
    20000
  );
  await step(
    'keyless local provider did not connect',
    () =>
      page.evaluate(async () => {
        const port = globalThis.fixtureModel.listening;
        const { settings } = document.querySelector('slicc-app').model;
        await settings.connect('local', undefined, {
          endpoint: `http://${port}.kernel.localhost/v1`,
        });
      }),
    30000
  );
  await step(
    'fixture model not listed',
    () =>
      page.waitForFunction(
        (id) => {
          const { settings } = document.querySelector('slicc-app').model;
          return (
            globalThis.fixtureModel.listed &&
            settings.accounts().some((a) => a.id === 'local' && a.status === 'connected') &&
            settings.models().some((m) => m.id === id)
          );
        },
        model,
        { timeout: 30000 }
      ),
    31000
  );
  await step(
    'active agent did not select the fixture model',
    async () => {
      await page.evaluate((id) => {
        const { agent } = document.querySelector('slicc-app').model;
        return agent.setModel(agent.active(), id);
      }, model);
      await page.waitForFunction(selectedFixtureModel, model, { timeout: 30000 });
    },
    35000
  );
}
