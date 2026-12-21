import { attachKernel, createNodeKernel, memoryRoot } from '@ai-ecoverse/slicc-kernel/node';
import { createFolders } from '../../src/seed/mounts.js';

export function memoryStorage(seed = {}) {
  const items = new Map(Object.entries(seed));
  return {
    getItem: (key) => (items.has(key) ? items.get(key) : null),
    setItem: (key, value) => void items.set(key, String(value)),
    removeItem: (key) => void items.delete(key),
    json: (key) => JSON.parse(items.get(key) ?? 'null'),
  };
}

const timers = { setTimeout: () => 0, clearTimeout() {} };

export async function seven(
  t,
  { storage, scope, root = memoryRoot(), linked = null, points = [] }
) {
  const picked = [];
  const folders = createFolders({
    storage,
    scope,
    linked,
    mark() {},
    attach: attachKernel,
    timers,
    document: null,
    protects: () => false,
    pick: async () => {
      picked.push('showDirectoryPicker');
      throw Object.assign(new Error('cancelled'), { name: 'AbortError' });
    },
  });
  const kernel = await createNodeKernel({ root, users: 'off', ...folders.options });
  t.after(() => kernel.terminate());
  const client = await attachKernel(await kernel.connect());
  for (const point of ['/mnt', ...points])
    if (!(await client.fs.exists(point))) await client.fs.mkdir(point);
  const model = { files: { on() {}, list: async () => [], changes: () => [] } };
  const { files } = await folders.attach(kernel, model);
  return { kernel, client, files, folders, picked, root };
}

export function next(files, type, wanted, ms = 10000) {
  return new Promise((resolve, reject) => {
    const seen = [];
    const timer = setTimeout(
      () => reject(new Error(`no ${type} event matched in ${ms} ms; saw ${JSON.stringify(seen)}`)),
      ms
    );
    const off = files.on(type, (detail) => {
      seen.push(detail);
      if (!wanted(detail)) return;
      clearTimeout(timer);
      off();
      resolve(detail);
    });
  });
}
