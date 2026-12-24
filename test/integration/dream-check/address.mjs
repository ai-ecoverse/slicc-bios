import { appendFileSync } from 'node:fs';
import { argv, env } from 'node:process';
import { fileURLToPath } from 'node:url';

const REPO = 'ai-ecoverse/slicc-bios';
const PREVIEW = /^https:\/\/bb-[a-z0-9-]+\.sliccy\.ai\/$/;
export const LIVE = ['https://seven.sliccy.ai/', 'https://www.sliccy.ai/7/'];

export const buildOf = (text) => /^BUILD_ID=([0-9a-f]{40})$/m.exec(text)?.[1] ?? null;

export async function servedCommit(address, fetcher = fetch) {
  const response = await fetcher(new URL('seed/os-release', address), {
    cache: 'no-store',
    redirect: 'error',
    signal: AbortSignal.timeout(30_000),
  });
  const commit = response.ok ? buildOf(await response.text()) : null;
  if (!commit) throw new Error(`${address} doesn't say which commit it serves`);
  return commit;
}

async function released(address, commit, api) {
  const { tag_name: tag } = await api('releases/latest');
  const { sha } = await api(`commits/${tag}`);
  if (sha !== commit) throw new Error(`${address} serves ${commit}, not ${tag}, which is ${sha}`);
}

async function previewed(address, commit, api) {
  const { parents, committer, commit: made } = await api(`commits/${commit}`);
  const [, head] = parents;
  const merged = parents.length === 2 && committer?.login === 'web-flow';
  const pulls = [];
  for (let page = 1; pulls.length === (page - 1) * 100; page += 1)
    pulls.push(...(await api(`pulls?state=open&per_page=100&page=${page}`)));
  const ours = pulls.some(
    (pull) => pull.head.repo?.full_name === REPO && pull.head.sha === head?.sha
  );
  if (!merged || made.verification?.verified !== true || !ours)
    throw new Error(`${address} serves ${commit}, which isn't an open pull request at its head`);
}

export async function admitted(address, { api, served = servedCommit }) {
  const live = LIVE.includes(address);
  if (!live && !PREVIEW.test(address))
    throw new Error(`${address} is neither a live address nor a pull request's preview`);
  const commit = await served(address);
  await (live ? released : previewed)(address, commit, api);
  return commit;
}

async function github(path) {
  const response = await fetch(`https://api.github.com/repos/${REPO}/${path}`, {
    headers: { accept: 'application/vnd.github+json', authorization: `Bearer ${env.GH_TOKEN}` },
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) throw new Error(`GitHub answered ${response.status} for ${path}`);
  return response.json();
}

if (argv[1] === fileURLToPath(import.meta.url)) {
  const commit = await admitted(env.ADDRESS, { api: github });
  appendFileSync(env.GITHUB_ENV, `COMMIT=${commit}\n`);
  console.log(`${env.ADDRESS} serves ${commit}`);
}
