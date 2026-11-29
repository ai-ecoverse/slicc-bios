export const DEMO_KEY = 'demo';
export const DEMO_NAME = 'polyglot';
export const DEMO_BASE = '/opt/polyglot/';

export function wanted(hash) {
  return new URLSearchParams(String(hash ?? '').replace(/^#/, '')).get(DEMO_KEY) === DEMO_NAME;
}

async function bytes(fetcher, url) {
  const response = await fetcher(url);
  if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
  return new Uint8Array(await response.arrayBuffer());
}

async function hex(data) {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', data));
  return Array.from(digest, (b) => b.toString(16).padStart(2, '0')).join('');
}

async function checked(fetcher, url, { bytes: size, sha256 } = {}) {
  const data = await bytes(fetcher, url);
  if (size !== undefined && data.byteLength !== size)
    throw new Error(`${url}: ${data.byteLength} bytes, expected ${size}`);
  if (sha256 && (await hex(data)) !== sha256) throw new Error(`${url}: sha256 mismatch`);
  return data;
}

async function present(root, path, size) {
  const names = path.split('/').filter(Boolean);
  try {
    let dir = root;
    for (const name of names.slice(0, -1)) dir = await dir.getDirectoryHandle(name);
    return (await (await dir.getFileHandle(names.at(-1))).getFile()).size === size;
  } catch {
    return false;
  }
}

async function writeOpfs(root, path, data) {
  const names = path.split('/').filter(Boolean);
  let dir = root;
  for (const name of names.slice(0, -1)) dir = await dir.getDirectoryHandle(name, { create: true });
  const writable = await (await dir.getFileHandle(names.at(-1), { create: true })).createWritable();
  await writable.write(data);
  await writable.close();
}

export async function seedDemo({
  client,
  root,
  base = new URL(DEMO_BASE, location.href),
  fetcher = (url) => fetch(url),
  now = () => performance.now(),
}) {
  const started = now();
  const manifest = await (await fetcher(new URL('manifest.json', base))).json();
  const home = manifest.home;
  const out = [];
  for (const image of manifest.images ?? []) {
    if (await present(root, image.path, image.bytes)) continue;
    await writeOpfs(root, image.path, await checked(fetcher, new URL(image.url, base), image));
    out.push(image.path);
  }
  const made = await client.run(['mkdir', '-p', home]);
  if (made.status !== 0) throw new Error(`mkdir ${home}: ${made.stderr.trim()}`);
  const paths = [];
  for (const file of manifest.files) {
    const path = `${home}/${file.name}`;
    await client.fs.writeFile(path, await checked(fetcher, new URL(file.name, base), file));
    paths.push(path);
  }
  const mode = await client.run(['chmod', '+x', ...paths]);
  if (mode.status !== 0) throw new Error(`chmod: ${mode.stderr.trim()}`);
  return { home, files: [...out, ...paths], ms: Math.round(now() - started) };
}

export function demoHook({ client, root, log = console.info, target = globalThis }) {
  let running = null;
  const go = () => {
    if (!wanted(target.location?.hash) || running) return running;
    running = client()
      .then((attached) => seedDemo({ client: attached, root }))
      .then((result) => {
        log(`polyglot demo: seeded ${result.files.join(', ')} in ${result.ms} ms`);
        return result;
      })
      .catch((error) => {
        log(`polyglot demo: ${error.message}`);
        running = null;
        throw error;
      });
    return running;
  };
  target.addEventListener?.('hashchange', () => void go()?.catch(() => {}));
  void go()?.catch(() => {});
  return go;
}
