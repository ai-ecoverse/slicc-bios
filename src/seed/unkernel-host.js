import { FsError } from 'unkernel';

const decoder = new TextDecoder();

function parts(path) {
  return path.split('/').filter((part) => part && part !== '.');
}

function missing(path) {
  return new FsError('ENOENT', path);
}

function domError(error, path) {
  if (error instanceof FsError) return error;
  switch (error?.name) {
    case 'NotFoundError':
      return new FsError('ENOENT', path);
    case 'TypeMismatchError':
      return new FsError('ENOTDIR', path);
    case 'InvalidModificationError':
      return new FsError('ENOTEMPTY', path);
    case 'NoModificationAllowedError':
      return new FsError('EBUSY', path);
    case 'QuotaExceededError':
      return new FsError('ENOSPC', path);
    case 'NotAllowedError':
      return new FsError('EACCES', path);
    default:
      return new FsError('EIO', `${path}: ${error?.message ?? error}`);
  }
}

async function guarded(path, action) {
  try {
    return await action();
  } catch (error) {
    throw domError(error, path);
  }
}

function openFile(path, handle, flags, { setMode, attrOf }) {
  let writable = null;
  let writing = Promise.resolve();
  const commit = async () => {
    await writing;
    if (!writable) return;
    const open = writable;
    writable = null;
    await open.close();
  };
  const writer = async () => {
    writable ??= await handle.createWritable({ keepExistingData: true });
    return writable;
  };
  return {
    async read(offset, length) {
      return guarded(path, async () => {
        await commit();
        const file = await handle.getFile();
        return new Uint8Array(await file.slice(offset, offset + length).arrayBuffer());
      });
    },
    ...(flags.write
      ? {
          write(offset, data) {
            const step = writing.then(async () => {
              const stream = await writer();
              await stream.write({ type: 'write', position: offset, data: data.slice() });
              return data.byteLength;
            });
            writing = step.catch(() => {});
            return guarded(path, () => step);
          },
        }
      : {}),
    async getattr() {
      await commit();
      return guarded(path, () => attrOf(path, { kind: 'file', handle }));
    },
    async setattr(attr) {
      if (attr.mode !== undefined) setMode(path, attr.mode);
      if (attr.size === undefined) return;
      await guarded(path, async () => {
        const stream = await writer();
        await stream.truncate(attr.size);
      });
    },
    fsync: () => guarded(path, commit),
    close: () => guarded(path, commit),
  };
}

export function opfsFs(root, { uid = 1000, gid = 1000, hide = [] } = {}) {
  const modes = new Map();
  const hidden = new Set(hide.map((path) => `/${parts(path).join('/')}`));
  const key = (path) => `/${parts(path).join('/')}`;

  async function dir(names, create = false) {
    let handle = root;
    for (const name of names) handle = await handle.getDirectoryHandle(name, { create });
    return handle;
  }

  async function entry(path) {
    const names = parts(path);
    if (hidden.has(key(path))) throw missing(path);
    if (!names.length) return { kind: 'directory', handle: root };
    const parent = await dir(names.slice(0, -1));
    const name = names.at(-1);
    try {
      return { kind: 'file', handle: await parent.getFileHandle(name) };
    } catch (error) {
      if (error?.name !== 'TypeMismatchError' && error?.name !== 'NotFoundError') throw error;
    }
    return { kind: 'directory', handle: await parent.getDirectoryHandle(name) };
  }

  function modeOf(path, kind) {
    const given = modes.get(key(path));
    if (given !== undefined) return given;
    if (kind === 'directory') return 0o755;
    return /\/bin\/[^/]+$/.test(key(path)) ? 0o755 : 0o644;
  }

  async function attrOf(path, found) {
    if (found.kind === 'directory')
      return { type: 'dir', mode: modeOf(path, 'directory'), uid, gid, size: 4096 };
    const file = await found.handle.getFile();
    return {
      type: 'file',
      mode: modeOf(path, 'file'),
      uid,
      gid,
      size: file.size,
      mtimeMs: file.lastModified,
      ctimeMs: file.lastModified,
    };
  }

  const helpers = {
    setMode: (path, mode) => modes.set(key(path), mode & 0o7777),
    attrOf,
  };

  return {
    getattr: (path) => guarded(path, async () => attrOf(path, await entry(path))),

    readdir: (path) =>
      guarded(path, async () => {
        const found = await entry(path);
        if (found.kind !== 'directory') throw new FsError('ENOTDIR', path);
        const list = [];
        for await (const [name, handle] of found.handle.entries()) {
          if (hidden.has(key(`${path}/${name}`))) continue;
          list.push({ name, type: handle.kind === 'directory' ? 'dir' : 'file' });
        }
        return list;
      }),

    open: (path, flags) =>
      guarded(path, async () => {
        const found = await entry(path);
        if (found.kind !== 'file') throw new FsError('EISDIR', path);
        const file = openFile(path, found.handle, flags, helpers);
        if (flags.truncate && flags.write) await file.setattr({ size: 0 });
        return file;
      }),

    create: (path, mode) =>
      guarded(path, async () => {
        const names = parts(path);
        const parent = await dir(names.slice(0, -1));
        const name = names.at(-1);
        const exists = await parent
          .getFileHandle(name)
          .then(() => true)
          .catch(() =>
            parent
              .getDirectoryHandle(name)
              .then(() => true)
              .catch(() => false)
          );
        if (exists) throw new FsError('EEXIST', path);
        const handle = await parent.getFileHandle(name, { create: true });
        modes.set(key(path), mode & 0o7777);
        return openFile(
          path,
          handle,
          { read: true, write: true, truncate: false, append: false },
          helpers
        );
      }),

    mkdir: (path, mode) =>
      guarded(path, async () => {
        const names = parts(path);
        const parent = await dir(names.slice(0, -1));
        const name = names.at(-1);
        const exists = await entry(path)
          .then(() => true)
          .catch(() => false);
        if (exists) throw new FsError('EEXIST', path);
        await parent.getDirectoryHandle(name, { create: true });
        modes.set(key(path), mode & 0o7777);
      }),

    remove: (path, isDir) =>
      guarded(path, async () => {
        const names = parts(path);
        const parent = await dir(names.slice(0, -1));
        const found = await entry(path);
        if (isDir && found.kind !== 'directory') throw new FsError('ENOTDIR', path);
        if (!isDir && found.kind === 'directory') throw new FsError('EISDIR', path);
        await parent.removeEntry(names.at(-1));
        modes.delete(key(path));
      }),

    rename: (from, to) =>
      guarded(from, async () => {
        const found = await entry(from);
        const names = parts(to);
        const parent = await dir(names.slice(0, -1));
        if (typeof found.handle.move !== 'function') throw new FsError('EXDEV', from);
        const existing = await entry(to).catch(() => null);
        if (existing?.kind === 'file' && found.kind === 'file')
          await parent.removeEntry(names.at(-1));
        await found.handle.move(parent, names.at(-1));
        const mode = modes.get(key(from));
        modes.delete(key(from));
        if (mode !== undefined) modes.set(key(to), mode);
      }),

    setattr: (path, attr) =>
      guarded(path, async () => {
        const found = await entry(path);
        if (attr.mode !== undefined) modes.set(key(path), attr.mode & 0o7777);
        if (attr.size !== undefined && found.kind === 'file') {
          const stream = await found.handle.createWritable({ keepExistingData: true });
          await stream.truncate(attr.size);
          await stream.close();
        }
      }),

    async statfs() {
      const { quota = 0, usage = 0 } = (await navigator.storage?.estimate?.()) ?? {};
      const bsize = 4096;
      return {
        bsize,
        blocks: Math.floor(quota / bsize),
        bfree: Math.floor((quota - usage) / bsize),
      };
    },
  };
}

const SIGNALS = {
  SIGINT: 'SIGINT',
  SIGTSTP: 'SIGTSTP',
  SIGQUIT: 'SIGQUIT',
  SIGHUP: 'SIGHUP',
  SIGTERM: 'SIGTERM',
  SIGKILL: 'SIGKILL',
  SIGCONT: 'SIGCONT',
};

export function terminalKernel(vm, { user, fallback = true } = {}) {
  return {
    async openTerminal(argv, { cwd, env, cols, rows, onData, user: who } = {}) {
      const [file, ...args] = argv ?? [];
      const options = {
        cols,
        rows,
        ...(cwd ? { cwd } : {}),
        ...(env ? { env } : {}),
        ...((who ?? user) === undefined ? {} : { user: who ?? user }),
      };
      let pty;
      try {
        pty = await vm.spawn(file, args, options);
      } catch (error) {
        if (!fallback || !file) throw error;
        pty = await vm.spawn(undefined, [], options);
      }
      const pump = pty.output
        .pipeTo(new WritableStream({ write: (bytes) => onData?.(bytes) }))
        .catch(() => {});
      const ended = pty.ended.then(async (end) => {
        await pump;
        if (end?.type === 'exit') return end.code ?? 0;
        if (end?.type === 'signal') return 128 + (end.signal ?? 0);
        return 1;
      });
      return {
        pid: pty.pid,
        exited: ended,
        write: (data) => void pty.write(data).catch(() => {}),
        resize: (c, r) => pty.resize(c, r),
        signal: (name) => pty.kill(SIGNALS[name] ?? 'SIGHUP'),
        close: () => void pty.close().catch(() => {}),
      };
    },
  };
}

async function readAll(stream) {
  const reader = stream.getReader();
  const chunks = [];
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
  }
  return decoder.decode(await new Blob(chunks).arrayBuffer());
}

export function hostCommands({ notify, sliccKernel } = {}) {
  return {
    'slicc-notify': async (ctx) => {
      const text = ctx.args.length ? ctx.args.join(' ') : await readAll(ctx.stdin);
      notify?.(text.trim());
      return 0;
    },
    'slicc-host': () =>
      `${JSON.stringify(
        {
          userAgent: navigator.userAgent,
          crossOriginIsolated: globalThis.crossOriginIsolated === true,
          hardwareConcurrency: navigator.hardwareConcurrency,
          deviceMemory: navigator.deviceMemory ?? null,
          origin: location.origin,
        },
        null,
        2
      )}\n`,
    'slicc-run': async (ctx) => {
      if (!sliccKernel) throw new Error('slicc-run: no slicc-kernel on this page');
      if (!ctx.args.length) throw new Error('usage: slicc-run <command> [args...]');
      const kernel = await sliccKernel();
      const out = ctx.stdout.getWriter();
      const err = ctx.stderr.getWriter();
      let chain = Promise.resolve();
      const send = (writer) => (text) => {
        chain = chain.then(() => writer.write(text)).catch(() => {});
      };
      const result = await kernel.run(['bash', '-c', ctx.args.join(' ')], {
        cwd: '/home',
        onStdout: send(out),
        onStderr: send(err),
      });
      await chain;
      return result.status ?? (result.signal ? 128 : 0);
    },
  };
}

export function settled(promise, ms, label) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`${label}: no answer in ${ms} ms`)), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}
