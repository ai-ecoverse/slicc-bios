export function memory(files) {
  const under = (prefix) => {
    const found = new Map();
    for (const path of Object.keys(files)) {
      if (!path.startsWith(prefix)) continue;
      const [name, ...rest] = path.slice(prefix.length).split('/');
      found.set(name, rest.length ? 'directory' : 'file');
    }
    return found;
  };
  const dir = (prefix) => {
    const handles = () =>
      [...under(prefix)].map(([name, kind]) =>
        kind === 'directory' ? { ...dir(`${prefix}${name}/`), name } : { kind, name }
      );
    return {
      kind: 'directory',
      async getDirectoryHandle(name, { create } = {}) {
        if (!create && under(prefix).get(name) !== 'directory')
          throw new DOMException(name, 'NotFoundError');
        return dir(`${prefix}${name}/`);
      },
      async getFileHandle(name, { create } = {}) {
        const path = `${prefix}${name}`;
        if (!(path in files) && !create) throw new DOMException(name, 'NotFoundError');
        return {
          getFile: async () => ({ text: async () => files[path] }),
          createWritable: async () => ({
            write: async (data) => {
              files[path] = String(data);
            },
            close: async () => {},
          }),
        };
      },
      async removeEntry(name) {
        for (const path of Object.keys(files))
          if (path === `${prefix}${name}` || path.startsWith(`${prefix}${name}/`))
            delete files[path];
      },
      async *values() {
        yield* handles();
      },
      async *entries() {
        for (const handle of handles()) yield [handle.name, handle];
      },
    };
  };
  return dir('');
}
