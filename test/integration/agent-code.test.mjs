import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { AGENT_BUDGET, agentUp, ready } from './bios.mjs';
import { launch } from './chrome.mjs';

const chrome = await launch({ tools: false, agent: true, timeout: 60000 });
after(() => chrome.close());

const AGENT = '/opt/agent/node_modules/@ai-ecoverse/slicc-agent';

const helpers = () => {
  const folder = async (parts, create) => {
    let dir = await navigator.storage.getDirectory();
    for (const part of parts) dir = await dir.getDirectoryHandle(part, { create });
    return dir;
  };
  const handle = async (path, create) => {
    const parts = path.split('/').filter(Boolean);
    const name = parts.pop();
    return (await folder(parts, create)).getFileHandle(name, { create });
  };
  window.readOpfs = async (path) => {
    try {
      return await (await (await handle(path, false)).getFile()).text();
    } catch {
      return null;
    }
  };
  window.writeOpfs = async (path, text) => {
    const writable = await (await handle(path, true)).createWritable();
    await writable.write(text);
    await writable.close();
  };
  window.sevenDependency = null;
  new BroadcastChannel('seven-agent-code').onmessage = ({ data }) => {
    window.sevenDependency = data;
  };
  window.agentBuild = () => ({
    adapter: document.querySelector('slicc-app')?.model?.agent?.sevenBuild ?? null,
    dependency: window.sevenDependency,
    chord: globalThis.sevenChord ?? null,
  });
};

const transformed = (page) =>
  page.evaluate(() =>
    performance.getEntriesByType('resource').flatMap((entry) => {
      const timing = entry.serverTiming.find(({ name }) => name === 'transform');
      return timing ? [{ url: entry.name, cached: timing.description === 'cached' }] : [];
    })
  );

const CHORD = '/opt/agent/node_modules/@earendil-works/chord';

async function upgrade(page, chord) {
  return page.evaluate(
    async (agent, chord) => {
      const kernel = '/opt/agent/node_modules/@ai-ecoverse/slicc-kernel';
      const main = await window.readOpfs(`${agent}/dist/main.js`);
      if (!/from "@ai-ecoverse\/slicc-kernel"/.test(main ?? ''))
        throw new Error("the agent worker's main.js no longer imports @ai-ecoverse/slicc-kernel");
      const port = await window.readOpfs(`${agent}/dist/spectrum/agent-port.js`);
      if (!/^(?:class AgentAdapter extends |var AgentAdapter = class extends )/m.test(port ?? ''))
        throw new Error(
          'agent-port.js declares no AgentAdapter class, neither as `class AgentAdapter extends` nor as `var AgentAdapter = class extends`'
        );
      const entries = {};
      const repoint = async (dir, key, field, marker) => {
        const manifest = JSON.parse(await window.readOpfs(`${dir}/package.json`));
        const entry = manifest.exports[key][field];
        const next = `${entry.slice(0, entry.lastIndexOf('/'))}/next.js`;
        await window.writeOpfs(
          `${dir}/${next.slice(2)}`,
          `export * from "./${entry.split('/').pop()}";\n${marker}\n`
        );
        manifest.exports[key] = { ...manifest.exports[key], [field]: next };
        await window.writeOpfs(`${dir}/package.json`, JSON.stringify(manifest));
        return entry;
      };
      entries.kernel = await repoint(
        kernel,
        '.',
        'default',
        'new BroadcastChannel("seven-agent-code").postMessage("next");'
      );
      if (chord) {
        if (!/from "@earendil-works\/chord\/context"/.test(port))
          throw new Error('agent-port.js no longer imports @earendil-works/chord/context');
        entries.chord = await repoint(
          chord,
          './context',
          'import',
          'globalThis.sevenChord = "next";'
        );
      }
      await window.writeOpfs(
        `${agent}/dist/spectrum/agent-port.js`,
        `${port}\nAgentAdapter.prototype.sevenBuild = 'next';\n`
      );
      const modules = '/opt/agent/node_modules/.modules.yaml';
      await window.writeOpfs(modules, (await window.readOpfs(modules)) ?? '');
      return entries;
    },
    AGENT,
    chord
  );
}

test("after an agent update that changes a module and a dependency's entry (slicc-kernel's, and Chord's while /opt/agent installs Chord as its own package), Restart agent re-transforms the agent's modules, and Restart and the next load both run the new agent code while seven's own transforms stay cached", {
  timeout: 35 * 60 * 1000,
}, async (t) => {
  const page = await chrome.page(t);
  await page.init(helpers);
  await page.init(() => performance.setResourceTimingBufferSize(20000));
  await page.goto('/');
  await ready(page);
  await agentUp(page);
  assert.deepEqual(await page.evaluate(() => window.agentBuild()), {
    adapter: null,
    dependency: null,
    chord: null,
  });

  const before = await transformed(page);
  const served = new Set(
    before
      .filter(({ url }) => new URL(url).pathname.startsWith('/opt/agent/'))
      .map(({ url }) => url)
  );
  assert.ok(served.size > 0, 'the agent served no transformed module before the update');
  const packages = [
    ...new Set(
      [...served]
        .map((url) => new URL(url).pathname)
        .filter((path) => !path.startsWith(`${AGENT}/`))
        .map(
          (path) => /^\/opt\/agent\/node_modules\/(@[^/]+\/[^/]+|[^/]+)\//.exec(path)?.[1] ?? path
        )
    ),
  ].sort();
  assert.ok(
    packages.includes('@ai-ecoverse/slicc-kernel'),
    `seven loaded no module of @ai-ecoverse/slicc-kernel from /opt/agent, whose entry this test moves; it loaded ${packages.join(', ') || 'only the agent'}`
  );
  const chord = packages.includes('@earendil-works/chord') ? CHORD : null;
  if (!chord)
    assert.equal(
      await page.evaluate((dir) => window.readOpfs(`${dir}/package.json`), CHORD),
      null,
      `/opt/agent has @earendil-works/chord installed, but seven loaded none of its modules; it loaded ${packages.join(', ')}`
    );
  t.diagnostic(
    chord
      ? `seven loads @earendil-works/chord from /opt/agent, so the update also moves its entry; it loaded ${packages.join(', ')}`
      : `/opt/agent has no @earendil-works/chord (the agent bundles it), so the moved dependency entry is slicc-kernel's only; seven loaded ${packages.join(', ')}`
  );
  const entries = await upgrade(page, chord);
  assert.match(entries.kernel, /^\.\/dist\/.+\.js$/);
  if (chord) assert.match(entries.chord, /^\.\/dist\/context\/.+\.js$/);
  await page.evaluate(() => {
    window.restarted = undefined;
    document
      .querySelector('slicc-app')
      .model.updates.act('agent', 'restart-agent')
      .then(
        () => 'ok',
        (error) => error.message
      )
      .then((result) => {
        window.restarted = result;
      });
  });
  assert.equal(await page.within(AGENT_BUDGET, () => window.restarted), 'ok');
  await page.until(
    (wanted) => {
      const build = window.agentBuild();
      return build.adapter === 'next' && build.dependency === 'next' && build.chord === wanted;
    },
    chord ? 'next' : null
  );
  t.diagnostic(
    `after Restart agent: ${JSON.stringify(await page.evaluate(() => window.agentBuild()))}`
  );
  const again = (await transformed(page)).slice(before.length).filter(({ url }) => served.has(url));
  assert.ok(again.length > 0, 'Restart agent fetched none of the modules the agent had served');
  assert.deepEqual(
    again.filter(({ cached }) => cached).map(({ url }) => new URL(url).pathname),
    [],
    'the agent update kept cached transforms of agent modules'
  );

  await page.reload();
  await ready(page);
  await agentUp(page, { label: 'agent on the next load' });
  assert.deepEqual(
    (await transformed(page))
      .filter(({ url, cached }) => !cached && !new URL(url).pathname.startsWith('/opt/agent/'))
      .map(({ url }) => new URL(url).pathname),
    [],
    'the agent update dropped transforms of modules outside /opt/agent/'
  );
  await page.until(
    (wanted) => {
      const build = window.agentBuild();
      return build.adapter === 'next' && build.dependency === 'next' && build.chord === wanted;
    },
    chord ? 'next' : null
  );
  t.diagnostic(
    `after the next load: ${JSON.stringify(await page.evaluate(() => window.agentBuild()))}`
  );
  assert.deepEqual(page.errors, []);
});
