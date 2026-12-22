export function memory(files) {
  const kinds = (prefix) => {
    const found = new Map();
    for (const path of Object.keys(files)) {
      if (!path.startsWith(prefix)) continue;
      const [name, ...rest] = path.slice(prefix.length).split('/');
      found.set(name, rest.length ? 'directory' : 'file');
    }
    return found;
  };
  const dir = (prefix) => ({
    kind: 'directory',
    name: prefix.split('/').filter(Boolean).pop() ?? '',
    async getDirectoryHandle(name, { create } = {}) {
      if (!create && kinds(prefix).get(name) !== 'directory')
        throw new DOMException(name, 'NotFoundError');
      return dir(`${prefix}${name}/`);
    },
    async getFileHandle(name, { create } = {}) {
      const path = `${prefix}${name}`;
      if (!(path in files) && !create) throw new DOMException(name, 'NotFoundError');
      return {
        kind: 'file',
        name,
        getFile: async () => ({ text: async () => files[path] }),
        createWritable: async () => ({
          write: async (data) => {
            files[path] = String(data);
          },
          close: async () => {},
        }),
      };
    },
    async *values() {
      for (const [name, kind] of kinds(prefix))
        yield kind === 'directory' ? dir(`${prefix}${name}/`) : { kind, name };
    },
  });
  return dir('');
}
