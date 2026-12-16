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

export async function watcherAgent(page, cleanup) {
  const source = await readFile(
    new URL('./fixtures/watcher-model-list.mjs', import.meta.url),
    'utf8'
  );
  await step(
    'real agent model did not attach',
    () =>
      page.waitForFunction(
        () => {
          const model = document.querySelector('slicc-app')?.model;
          return (
            model?.updates?.ready?.() &&
            model.settings?.providers?.().some((p) => p.id === 'local' && p.keyOptional)
          );
        },
        null,
        { timeout: 180000 }
      ),
    181000
  );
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
      await page.waitForFunction(
        (id) => {
          const { agent } = document.querySelector('slicc-app').model;
          return (
            !globalThis.fixtureModel.ended &&
            !globalThis.fixtureModel.unexpected &&
            agent.list().some((row) => row.id === agent.active() && row.model === id)
          );
        },
        model,
        { timeout: 30000 }
      );
    },
    35000
  );
}
