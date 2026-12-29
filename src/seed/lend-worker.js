import { HELD, LENT, PARTS, STORING } from './lend.js';

const STATE = 'var/';
const page = globalThis.self;
const id = crypto.randomUUID();
const name = `${LENT}${id}`;
const root = navigator.storage.getDirectory();
const directories = new Map();
let parts;
let serial = 0;

function directory(path) {
  if (!path) return root;
  if (directories.has(path)) return directories.get(path);
  const [last, ...above] = path.split('/').reverse();
  const found = directory(above.reverse().join('/')).then((parent) =>
    parent.getDirectoryHandle(last, { create: true })
  );
  directories.set(path, found);
  found.catch(() => directories.delete(path));
  return found;
}

const absent = (error) => {
  if (error?.name === 'NotFoundError') return null;
  throw error;
};

async function access(handle) {
  try {
    return await handle.createSyncAccessHandle();
  } catch (error) {
    if (error?.name === 'InvalidStateError') throw new DOMException(error.message, HELD);
    throw error;
  }
}

async function fill(handle, bytes) {
  const file = await access(handle);
  try {
    for (let at = 0; at < bytes.length; ) {
      const wrote = file.write(bytes.subarray(at), { at });
      if (!(wrote > 0)) throw new DOMException('no room for the file', 'QuotaExceededError');
      at += wrote;
    }
  } finally {
    file.close();
  }
}

async function filled(folder, name, bytes, place = () => {}) {
  const handle = await folder.getFileHandle(name, { create: true });
  try {
    await fill(handle, bytes);
    await place(handle);
  } catch (error) {
    if (error?.name !== HELD || folder === parts) await folder.removeEntry(name).catch(() => {});
    throw error;
  }
}

async function store(path, bytes) {
  const names = path.split('/');
  const name = names.pop();
  const folder = await directory(names.join('/'));
  const old = await folder.getFileHandle(name).catch(absent);
  if (!old && !path.startsWith(STATE)) return filled(folder, name, bytes);
  await filled(parts, `${id}.${++serial}`, bytes, async (handle) => {
    if (old) (await access(old)).close();
    await handle.move(folder, name);
  });
}

async function serving(life) {
  if (!life) return (task) => task();
  const { locks } = navigator;
  const pending = new Set();
  const idle = Promise.withResolvers();
  let over = false;
  await new Promise((resolve, reject) => {
    locks
      .request(`${STORING}${life}`, { mode: 'shared' }, () => {
        resolve();
        return idle.promise;
      })
      .catch(reject);
  });
  void locks.request(life, { mode: 'shared' }, async () => {
    over = true;
    await Promise.allSettled(pending);
    idle.resolve();
  });
  return async (task) => {
    if (over) throw new DOMException('the installer that asked for this stopped', 'AbortError');
    const work = task();
    pending.add(work);
    try {
      await work;
    } finally {
      pending.delete(work);
    }
  };
}

page.onmessage = async ({ data: asker, ports: [port] }) => {
  const serve = await serving(asker?.life);
  port.onmessage = async ({ data }) => {
    try {
      await serve(() => store(data.path, data.bytes));
      port.postMessage({ id: data.id });
    } catch ({ name, message }) {
      directories.clear();
      port.postMessage({ id: data.id, error: { name, message } });
    }
  };
  port.postMessage({ ready: name });
};

navigator.locks
  .request(name, async () => {
    const { prototype } = FileSystemFileHandle;
    for (const method of ['createSyncAccessHandle', 'move'])
      if (!(method in prototype)) throw new Error(`this browser has no ${method}`);
    parts = await directory(PARTS);
    page.postMessage({});
    return new Promise(() => {});
  })
  .catch(({ message }) => page.postMessage({ error: message }));
