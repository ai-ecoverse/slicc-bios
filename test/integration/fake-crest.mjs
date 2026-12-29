let numbered = 1000;

export function memoryFolder(
  files = {},
  { file = 0o644, folder = 0o755, numbers = false, top } = {}
) {
  const inos = new WeakMap();
  const numberOf = (node) => {
    if (!inos.has(node)) inos.set(node, ++numbered);
    return { ino: inos.get(node) };
  };
  const fail = (code, message) => Object.assign(new Error(`${code}: ${message}`), { code });
  const names = (path) => path.split('/').filter(Boolean);
  const FILE = 0o100000 | file;
  const DIR = 0o40000 | folder;
  const directory = () => ({ kind: 'directory', entries: new Map(), mtime: 1 });
  const root = directory();
  if (top) inos.set(root, top);
  const at = (path) => {
    let node = root;
    for (const name of names(path)) {
      node = node.kind === 'directory' ? node.entries.get(name) : undefined;
      if (!node) throw fail('ENOENT', path);
    }
    return node;
  };
  const parent = (path) => {
    const all = names(path);
    const dir = at(all.slice(0, -1).join('/'));
    if (dir.kind !== 'directory') throw fail('ENOTDIR', path);
    return [dir, all.at(-1)];
  };
  const attr = (node) => ({
    ...(node.kind === 'directory'
      ? { kind: 'directory', size: 0, mtime: node.mtime, mode: DIR }
      : { kind: 'file', size: node.data.length, mtime: node.mtime, mode: FILE }),
    ...(numbers ? numberOf(node) : {}),
  });
  const put = (path, text) => {
    const parts = names(path);
    let dir = root;
    for (const name of parts.slice(0, -1)) {
      if (!dir.entries.has(name)) dir.entries.set(name, directory());
      dir = dir.entries.get(name);
    }
    const data = new TextEncoder().encode(text);
    dir.entries.set(parts.at(-1), { kind: 'file', data, mtime: Date.now() });
  };
  for (const [path, text] of Object.entries(files)) put(path, text);

  const transports = [];
  function transport(readonly) {
    const handles = new Map();
    let next = 0;
    const writable = () => {
      if (readonly) throw fail('EROFS', 'the folder is read-only');
    };
    const ops = {
      stat: ({ path }) => attr(at(path)),
      list: ({ path }) => ({
        entries: [...at(path).entries].map(([name, node]) => ({ name, attr: attr(node) })),
      }),
      open({ path, write, create, truncate, exclusive }) {
        if (write || create || truncate) writable();
        const [dir, name] = parent(path);
        let node = dir.entries.get(name);
        const created = !node;
        if (node && exclusive) throw fail('EEXIST', path);
        if (!node && !create) throw fail('ENOENT', path);
        if (!node) {
          node = { kind: 'file', data: new Uint8Array(0), mtime: Date.now() };
          dir.entries.set(name, node);
        }
        if (node.kind !== 'file') throw fail('EISDIR', path);
        if (truncate) node.data = new Uint8Array(0);
        handles.set(++next, node);
        return { fh: next, created, attr: attr(node) };
      },
      release: ({ fh }) => void handles.delete(fh),
      mkdir({ path }) {
        writable();
        const [dir, name] = parent(path);
        if (dir.entries.has(name)) throw fail('EEXIST', path);
        dir.entries.set(name, { ...directory(), mtime: Date.now() });
      },
      unlink({ path }) {
        writable();
        const [dir, name] = parent(path);
        if (dir.entries.get(name)?.kind !== 'file') throw fail('ENOENT', path);
        dir.entries.delete(name);
      },
      rmdir({ path }) {
        writable();
        const [dir, name] = parent(path);
        if (at(path).entries.size) throw fail('ENOTEMPTY', path);
        dir.entries.delete(name);
      },
      rename({ from, to }) {
        writable();
        const [a, x] = parent(from);
        const [b, y] = parent(to);
        b.entries.set(y, at(from));
        a.entries.delete(x);
      },
      setattr({ path, mtime, size }) {
        writable();
        const node = at(path);
        if (mtime !== undefined) node.mtime = mtime;
        if (size !== undefined) node.data = node.data.slice(0, size);
      },
      statfs: () => ({ bsize: 4096, blocks: 1024, bfree: 1024 }),
    };
    const made = {
      capabilities: { ranges: true, maxIo: 65536 },
      token: `memory-${transports.length + 1}`,
      maxIo: 65536,
      readonly,
      async call(op, body = {}) {
        if (!ops[op]) throw fail('ENOSYS', op);
        return ops[op](body) ?? {};
      },
      async read(fh, offset, size) {
        const node = handles.get(fh);
        if (!node) throw fail('EBADF', String(fh));
        return node.data.slice(offset, offset + size);
      },
      async write(fh, offset, bytes) {
        writable();
        const node = handles.get(fh);
        if (!node) throw fail('EBADF', String(fh));
        const grown = new Uint8Array(Math.max(node.data.length, offset + bytes.length));
        grown.set(node.data);
        grown.set(bytes, offset);
        node.data = grown;
        node.mtime = Date.now();
      },
      hangUp() {},
      watch(signal, _onEvent, onOpen = () => {}) {
        onOpen();
        return new Promise((resolve) => {
          const done = () => {
            made.hangUp = () => {};
            resolve();
          };
          made.hangUp = done;
          if (signal.aborted) done();
          else signal.addEventListener('abort', done, { once: true });
        });
      },
    };
    transports.push(made);
    return made;
  }

  return {
    transport,
    transports,
    put,
    text: (path) => new TextDecoder().decode(at(path).data),
    has(path) {
      try {
        at(path);
        return true;
      } catch {
        return false;
      }
    },
  };
}

export function fakeCrest(folders, granted = new Map()) {
  const fail = (code, message) => Object.assign(new Error(`${code}: ${message}`), { code });
  const log = [];
  const queue = [];
  let made = 0;
  const bridge = Object.freeze({
    pick() {
      log.push(['pick']);
      const name = queue.shift();
      if (name === undefined) return Promise.resolve(null);
      const source = `crest:${name.toLowerCase()}-${++made}`;
      granted.set(source, name);
      return Promise.resolve({ source, name });
    },
    async connect(source, options) {
      log.push(['connect', source, options]);
      const name = granted.get(source);
      if (name === undefined) throw fail('ENOENT', `Sliccy Browser doesn’t know ${source}`);
      return folders[name].transport(options.readonly);
    },
    async forget(source) {
      log.push(['forget', source]);
      granted.delete(source);
    },
  });
  return {
    bridge,
    log,
    granted,
    choose: (...names) => queue.push(...names),
    calls: (kind) => log.filter(([what]) => what === kind).map(([, ...rest]) => rest),
  };
}
