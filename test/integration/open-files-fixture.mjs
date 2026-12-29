import { readFile } from 'node:fs/promises';
import { gunzipSync } from 'node:zlib';
import { createNodeKernel } from '@ai-ecoverse/slicc-kernel/node';
import { unpackTar } from 'modern-tar';
import { download } from '../../node_modules/@ai-ecoverse/slicc-shared-web/harness/cdn.mjs';
import { fileOpens, shownFiles } from '../../src/seed/open-files.js';
import { gestures, pageRequests } from '../../src/seed/requests.js';
import { terminalTag } from '../../src/seed/tags.js';
import { shown } from '../../src/sw/shown.js';
import { bounded } from './full-storage-security-fixture.mjs';

export const ORIGIN = 'https://seven.sliccy.ai';
export const TERMINAL = terminalTag('t1');
export const OPEN = await readFile(
  new URL('../../node_modules/@ai-ecoverse/slicc-open/bin/open', import.meta.url),
  'utf8'
);

const { packages } = JSON.parse(
  await readFile(new URL('../../src/packages/package-lock.json', import.meta.url), 'utf8')
);
const PROGRAMS = ['wasm-bash', 'wasm-coreutils'].map((name) => `node_modules/@ai-ecoverse/${name}`);

export async function shell(t, options) {
  const kernel = await createNodeKernel({ users: 'enforce', ...options });
  t.after(() => kernel.terminate());
  for (const at of PROGRAMS)
    for (const { header, data } of await unpackTar(
      gunzipSync(await download(packages[at].resolved))
    ))
      if (header.type === 'file')
        await kernel.writeFile(`/${at}/${header.name.replace(/^package\//, '')}`, data);
  await kernel.writeFile('/usr/local/open', OPEN);
  return kernel;
}

export const ran = (kernel, command, tag) =>
  bounded(kernel.run(['bash', '-c', command], { cwd: '/home', tag }), command, 60_000);

export function page({ url = `${ORIGIN}/os/`, most } = {}) {
  const container = Object.assign(new EventTarget(), { startMessages() {} });
  const client = {
    url,
    postMessage: (data, ports) =>
      container.dispatchEvent(Object.assign(new Event('message'), { data, ports })),
  };
  const seen = { active: true, answer: true, asked: [], closed: 0, opened: [], saved: [] };
  const opens = fileOpens({
    show: shownFiles({ container, origin: new URL(url).origin, ...(most && { most }) }),
    open: (at) => seen.opened.push(at),
    save: (name, blob) => seen.saved.push({ name, blob }),
    ...(most && { most }),
  });
  const gesture = gestures({
    ask: (prompt) => {
      const answer = Promise.withResolvers();
      seen.asked.push(prompt);
      if (seen.answer !== null) answer.resolve(seen.answer);
      const close = () => {
        seen.closed += 1;
        answer.resolve(false);
      };
      return { result: answer.promise, close };
    },
    active: () => seen.active,
    rest: 0,
  });
  const requests = pageRequests({ handlers: opens, gesture });
  return { client, gesture, opens, requests, seen };
}

export async function fetched(pages, url, headers = {}) {
  const { pathname } = new URL(url);
  const clients = { matchAll: async () => pages };
  const response = await shown(new Request(url, { headers }), pathname, { clients, scope: '/' });
  return {
    status: response.status,
    headers: Object.fromEntries(response.headers),
    body: Buffer.from(await response.arrayBuffer()),
  };
}

export async function until(check, saw, ms = 60_000) {
  const deadline = Date.now() + ms;
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`${saw()} within ${ms} ms`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}
