import { digest } from './beta.js';
import { compare } from './packages.js';
import { fetchText, pnpm, readable, remove, text, write } from './update.js';

const LOCK = 'pnpm-lock.yaml';
export const FILES = ['package.json', LOCK, 'pnpm-workspace.yaml'];

export const folder = (id) => `opt/slicc/${id}`;
export const receipt = (id) => `var/lib/slicc/optional/${id}/package.json`;
const marker = (id) => `var/lib/slicc/optional/${id}/readable`;
export const pthName = (id) => `slicc-${id}.pth`;
export const PYTHON = 'opt/slicc/python';
const CUSTOMIZE = `import site\n\nsite.addsitedir('/${PYTHON}')\n`;

export async function loadProject(id, from) {
  const files = {};
  for (const name of FILES) files[name] = await fetchText(`projects/${id}/${name}`, from);
  const manifest = JSON.parse(files['package.json']);
  return { files, name: manifest.name, version: manifest.version };
}

async function stored(root, path) {
  const names = path.split('/');
  const name = names.pop();
  try {
    let dir = root;
    for (const part of names) dir = await dir.getDirectoryHandle(part);
    return await (await (await dir.getFileHandle(name)).getFile()).text();
  } catch (error) {
    if (error?.name === 'NotFoundError') return null;
    throw error;
  }
}

export async function projectVersion(root, id) {
  const data = await stored(root, receipt(id));
  if (data === null) return null;
  const { version } = JSON.parse(data) ?? {};
  if (typeof version !== 'string' || !version) throw new Error(`${receipt(id)} names no version`);
  return version;
}

export async function projectBehind(root, id, { version, files }) {
  const kept = JSON.parse((await text(root, receipt(id))) ?? '{}');
  const own = await text(root, `${folder(id)}/${LOCK}`);
  if (own === null) return null;
  const [mine, shipped] = [await digest(own), await digest(files[LOCK])];
  if (kept.lock) {
    const untouched = [kept.lock, kept.trying].includes(mine);
    const due = Boolean(kept.trying) || kept.lock !== shipped;
    return untouched && due && compare(version, kept.version) >= 0;
  }
  if (kept.version !== version || mine !== shipped) return null;
  await write(root, receipt(id), `${JSON.stringify({ ...kept, lock: shipped })}\n`);
  return false;
}

async function handle(dir, path, create = false) {
  for (const part of path.split('/')) dir = await dir.getDirectoryHandle(part, { create });
  return dir;
}

async function entries(dir) {
  const found = [];
  for await (const child of dir.values()) found.push(child);
  return found;
}

export async function sitePackages(root, id) {
  const base = `${folder(id)}/node_modules`;
  const found = [];
  let scopes;
  try {
    scopes = await entries(await handle(root, base));
  } catch {
    return found;
  }
  for (const scope of scopes.filter((child) => child.kind === 'directory')) {
    const names = scope.name.startsWith('@')
      ? (await entries(scope))
          .filter((child) => child.kind === 'directory')
          .map((child) => `${scope.name}/${child.name}`)
      : [scope.name];
    for (const name of names) {
      const manifest = JSON.parse((await text(root, `${base}/${name}/package.json`)) ?? '{}');
      const site = manifest.slicc?.python?.sitePackages;
      if (site) found.push({ name, site });
    }
  }
  return found.sort((a, b) => a.name.localeCompare(b.name));
}

export async function writePth(root, id) {
  const found = await sitePackages(root, id);
  if (!found.length) return null;
  const lines = found.map(({ name, site }) => `/${folder(id)}/node_modules/${name}/${site}`);
  const path = `${PYTHON}/${pthName(id)}`;
  await write(root, `${PYTHON}/sitecustomize.py`, CUSTOMIZE);
  await write(root, path, `${lines.join('\n')}\n`);
  return path;
}

const removeIn = (root, path) => remove(root, path);

export async function installProject({ root, kernel, id, project, report, to }) {
  const lock = await digest(project.files[LOCK]);
  const kept = JSON.parse((await text(root, receipt(id))) ?? 'null');
  if (kept) await write(root, receipt(id), `${JSON.stringify({ ...kept, trying: lock })}\n`);
  for (const name of FILES) await write(root, `${folder(id)}/${name}`, project.files[name]);
  await pnpm(kernel, `/${folder(id)}`, report, to);
  await readable(kernel, `/${folder(id)}`);
  await write(root, marker(id), '1\n');
  const pth = await writePth(root, id);
  await write(
    root,
    receipt(id),
    `${JSON.stringify({ name: project.name, version: project.version, pth, lock })}\n`
  );
}

export async function removeProject(root, id) {
  const pth = JSON.parse((await text(root, receipt(id))) ?? '{}').pth;
  if (pth) await removeIn(root, pth);
  await removeIn(root, folder(id));
  await removeIn(root, receipt(id));
}

export async function movePth(root, id) {
  const kept = JSON.parse((await text(root, receipt(id))) ?? 'null');
  if (!kept?.pth || kept.pth.startsWith(`${PYTHON}/`)) return false;
  const pth = await writePth(root, id);
  await removeIn(root, kept.pth);
  await write(root, receipt(id), `${JSON.stringify({ ...kept, pth })}\n`);
  return true;
}

export async function normalizeProject(root, kernel, id) {
  if ((await text(root, marker(id))) !== null) return false;
  await readable(kernel, `/${folder(id)}`);
  await write(root, marker(id), '1\n');
  return true;
}
