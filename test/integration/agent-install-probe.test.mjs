import { readFile } from 'node:fs/promises';
import { after, test } from 'node:test';
import { download } from '../../node_modules/@ai-ecoverse/slicc-shared-web/harness/cdn.mjs';
import { agentUp, ready } from './bios.mjs';
import { launch } from './chrome.mjs';
import { fakeLlm } from './fake-llm.mjs';

const BUNDLE =
  'https://registry.npmjs.org/@ai-ecoverse/slicc-agent/-/slicc-agent-10.1.2-bundle.0.tgz';
const fixture = new URL('fixtures/agent-bundle/', import.meta.url);
const tarball = await readFile(new URL('slicc-agent-10.1.2-bundle.0.tgz', fixture));

const chrome = await launch({ tools: false, intercept: [], agent: true, timeout: 60000 });
const llm = await fakeLlm(chrome.cdp, {
  hosts: ['https://registry.npmjs.org/'],
  answer: async (request) => {
    if (request.url === BUNDLE)
      return {
        status: 200,
        headers: [['content-type', 'application/octet-stream']],
        body: tarball,
      };
    const type = request.url.endsWith('.tgz') ? 'application/octet-stream' : 'application/json';
    return { status: 200, headers: [['content-type', type]], body: await download(request.url) };
  },
});
after(async () => {
  await llm.close();
  await chrome.close();
});

function watcher() {
  window.timeline = [];
  window.execs = [];
  const t0 = Date.now();
  window.t0 = t0;
  const watch = () => {
    const updates = document.querySelector('slicc-app')?.model?.updates;
    if (!updates?.on) return setTimeout(watch, 20);
    let last = '';
    const note = () => {
      const row = updates.list().find((item) => item.id === 'agent');
      if (!row) return;
      const line = (row.log ?? '').trim().split('\n').at(-1) ?? '';
      const key = `${row.state}|${row.progress ? `${row.progress.phase} ${row.progress.done}/${row.progress.total}` : ''}|${line}`;
      if (key === last) return;
      last = key;
      window.timeline.push({ at: Date.now() - t0, key });
    };
    note();
    updates.on('items', note);
  };
  watch();
  const trace = async () => {
    if (typeof globalThis.sliccKernelClient !== 'function') return setTimeout(trace, 20);
    const client = await globalThis.sliccKernelClient();
    await client.trace(
      'bios-installer',
      ({ events }) => {
        for (const event of events)
          window.execs.push({
            type: event.type,
            pid: event.pid,
            argv: (event.argv ?? []).slice(0, 3).join(' '),
            status: event.status,
            at: event.at - t0,
          });
      },
      { limit: 65536 }
    );
  };
  globalThis.sliccKernelDebug = true;
  trace().catch((error) => window.execs.push({ error: error.message }));
}

async function counted() {
  const root = await navigator.storage.getDirectory();
  const modules = await (
    await (await root.getDirectoryHandle('opt')).getDirectoryHandle('agent')
  ).getDirectoryHandle('node_modules');
  let files = 0;
  let dirs = 0;
  let bytes = 0;
  const walk = async (dir) => {
    for await (const handle of dir.values()) {
      if (handle.kind === 'directory') {
        dirs += 1;
        await walk(handle);
      } else {
        files += 1;
        bytes += (await handle.getFile()).size;
      }
    }
  };
  await walk(modules);
  return { files, dirs, bytes };
}

async function probe(t, label, overrides) {
  const page = await chrome.page(t);
  for (const [path, body] of Object.entries(overrides)) chrome.overrides.set(path, body);
  t.after(() => {
    for (const path of Object.keys(overrides)) chrome.overrides.delete(path);
  });
  await page.init(() => {
    globalThis.sliccKernelDebug = true;
  });
  await page.init(watcher);
  const opened = Date.now();
  await page.goto('/');
  await ready(page, undefined, { tools: false });
  const booted = Date.now();
  let outcome = 'up';
  await agentUp(page, { label, budget: 10 * 60 * 1000, stall: 4 * 60 * 1000 }).catch((error) => {
    outcome = error.message.split('\n').slice(0, 3).join(' | ');
  });
  const up = Date.now();
  const { timeline, execs, t0 } = await page.evaluate(() => ({
    timeline: window.timeline,
    execs: window.execs,
    t0: window.t0,
  }));
  const tree = await page.evaluate(counted).catch((error) => ({ error: error.message }));
  console.log(
    `PROBE ${label}: ${JSON.stringify({ outcome, boot: booted - opened, upFromT0: up - t0, tree })}`
  );
  for (const row of timeline) console.log(`PROBE ${label} state +${row.at} ${row.key}`);
  for (const row of execs) console.log(`PROBE ${label} exec ${JSON.stringify(row)}`);
}

const read = async (name) => readFile(new URL(name, fixture), 'utf8');

test('probe: a bundled agent, cold', { timeout: 20 * 60 * 1000 }, async (t) => {
  await probe(t, 'bundled', {
    '/packages/agent/package.json': await read('package.json'),
    '/packages/agent/pnpm-lock.yaml': await read('pnpm-lock.yaml'),
    '/packages/agent/pnpm-workspace.yaml': await read('pnpm-workspace.yaml'),
  });
});

test('probe: a bundled agent, cold, again', { timeout: 20 * 60 * 1000 }, async (t) => {
  await probe(t, 'bundled-2', {
    '/packages/agent/package.json': await read('package.json'),
    '/packages/agent/pnpm-lock.yaml': await read('pnpm-lock.yaml'),
    '/packages/agent/pnpm-workspace.yaml': await read('pnpm-workspace.yaml'),
  });
});
