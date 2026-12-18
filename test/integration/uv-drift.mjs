import { readFile, writeFile } from 'node:fs/promises';
import { argv, env, exit } from 'node:process';
import { pathToFileURL } from 'node:url';
import { satisfies } from '../../src/seed/beta.js';
import { fetcher, npmOf } from './catalog.mjs';
import { fakeNpm } from './npm-fixture.mjs';

const REGISTRY = 'https://registry.npmjs.org/';
export const UV = '@ai-ecoverse/wasi-uv';
export const PYTHON = '@ai-ecoverse/wasix-python';
const KERNEL = '@ai-ecoverse/slicc-kernel';
export const TITLE = 'uv drift: wasi-uv and the catalog’s Python';
export const RECORD = new URL('fixtures/uv-drift.json', import.meta.url);

export const differs = (uv, pin, offer) =>
  `wasi-uv ${uv}'s python pin ${pin} differs from the catalog's offer ${offer}, so uv would bring a second Python (expected after a wasix-python release until homescoop re-pins wasi-uv)`;

export async function recorded(file = RECORD) {
  return JSON.parse(await readFile(file, 'utf8'));
}

export function drifted(record) {
  const [uv] = record[UV];
  const last = record[PYTHON].at(-1);
  const offer = last.version.replace(/-(\d+)$/, (_, build) => `-${Number(build) + 1}`);
  return {
    record: { ...record, [PYTHON]: [...record[PYTHON], { ...last, version: offer }] },
    cause: differs(uv.version, uv.dependencies[PYTHON], offer),
    uv: uv.version,
    pin: uv.dependencies[PYTHON],
    offer,
  };
}

export function recordedNpm(record) {
  const releases = [UV, PYTHON].flatMap((name) =>
    record[name].map(({ commands, abi, ...release }) => ({
      ...release,
      name,
      commands: Object.fromEntries(commands.map((command) => [command, {}])),
      ...(abi ? { slicc: { python: { abi } } } : {}),
    }))
  );
  return fakeNpm(releases).fetcher;
}

export async function uvDrift(fetch = fetcher) {
  const { entries, npm } = await npmOf(fetch);
  const offer = (name) => npm.offer({ ...entries[name], package: name });
  const [uv, python] = await Promise.all([offer(UV), offer(PYTHON)]);
  const found = { uv: uv.version, python: python.version, pin: null, problems: [] };
  for (const [name, one] of [
    [UV, uv],
    [PYTHON, python],
  ])
    if (one.withheld) found.problems.push(`seven offers no ${name}: ${one.withheld}`);
  if (found.problems.length) return found;
  const doc = await (await fetch(`${REGISTRY}${UV}/${encodeURIComponent(uv.version)}`)).json();
  found.pin = doc.dependencies?.[PYTHON] ?? null;
  if (found.pin !== python.version)
    found.problems.push(differs(uv.version, found.pin, python.version));
  if (uv.commands.join(' ') !== 'uv uvx')
    found.problems.push(`wasi-uv ${uv.version} gives ${uv.commands.join(', ')}, not uv and uvx`);
  const lock = JSON.parse(
    await readFile(new URL('../../src/packages/package-lock.json', import.meta.url), 'utf8')
  );
  const kernel = lock.packages[`node_modules/${KERNEL}`].version;
  const floor = doc.engines?.['slicc-kernel'];
  if (floor && !satisfies(kernel, floor))
    found.problems.push(`slicc-kernel ${kernel} doesn't meet wasi-uv ${uv.version}'s ${floor}`);
  return found;
}

async function alert({ problems }) {
  const { GH_TOKEN, GITHUB_REPOSITORY: repo, GITHUB_SHA: sha, GITHUB_RUN_ID: id } = env;
  const api = env.GITHUB_API_URL ?? 'https://api.github.com';
  const run = `${env.GITHUB_SERVER_URL ?? 'https://github.com'}/${repo}/actions/runs/${id}`;
  const call = async (method, path, body) => {
    const response = await fetch(`${api}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${GH_TOKEN}`,
        accept: 'application/vnd.github+json',
        'content-type': 'application/json',
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(60000),
    });
    if (!response.ok)
      throw new Error(`${method} ${path}: ${response.status} ${await response.text()}`);
    return response.json();
  };
  const query = `repo:${repo} is:issue in:title "${TITLE}"`;
  const { items } = await call('GET', `/search/issues?q=${encodeURIComponent(query)}`);
  const issue = items.find((item) => item.title === TITLE);
  const at = `[run ${id}](${run}) on main \`${sha}\``;
  if (!problems.length) {
    if (issue?.state !== 'open') return;
    await call('POST', `/repos/${repo}/issues/${issue.number}/comments`, {
      body: `Recovered in scheduled ${at}.`,
    });
    await call('PATCH', `/repos/${repo}/issues/${issue.number}`, { state: 'closed' });
    return;
  }
  const body = [
    ...problems.map((line) => `- ${line}`),
    '',
    'A brief mismatch after each wasix-python release is expected until homescoop re-pins wasi-uv. If it lasts, re-pin wasi-uv in homescoop or move the catalog’s Python range in `src/packages/optional/catalog.json`, then re-record `test/integration/fixtures/uv-drift.json` with `node test/integration/uv-drift.mjs --record && npm run format`.',
  ].join('\n');
  if (!issue) return call('POST', `/repos/${repo}/issues`, { title: TITLE, body });
  if (issue.state === 'open' && issue.body === body) return;
  await call('PATCH', `/repos/${repo}/issues/${issue.number}`, { state: 'open', body });
  await call('POST', `/repos/${repo}/issues/${issue.number}/comments`, {
    body: `Still drifting in scheduled ${at}.`,
  });
}

async function record() {
  const pick = (doc) => ({
    version: doc.version,
    ...(doc.dependencies ? { dependencies: doc.dependencies } : {}),
    ...(doc.engines ? { engines: doc.engines } : {}),
    commands: Object.keys(doc.slicc?.commands ?? {}),
    ...(doc.slicc?.python?.abi ? { abi: doc.slicc.python.abi } : {}),
    ...(doc.deprecated ? { deprecated: doc.deprecated } : {}),
  });
  const [uv, python] = await Promise.all(
    [UV, PYTHON].map(async (name) => (await fetcher(`${REGISTRY}${name}`)).json())
  );
  const { range } = (await npmOf()).entries[PYTHON];
  const series = range.split('.').slice(0, 2).join('.');
  const found = {
    recorded: new Date().toISOString().slice(0, 10),
    [UV]: [pick(uv.versions[uv['dist-tags'].latest])],
    [PYTHON]: Object.values(python.versions)
      .filter((doc) => doc.version.startsWith(`${series}.`))
      .map(pick),
  };
  await writeFile(RECORD, `${JSON.stringify(found, null, 2)}\n`);
}

if (argv[1] && import.meta.url === pathToFileURL(argv[1]).href) {
  if (argv.includes('--record')) {
    await record();
    exit(0);
  }
  const at = argv.indexOf('--recorded');
  const file = at > 0 && argv[at + 1] && !argv[at + 1].startsWith('--') ? argv[at + 1] : RECORD;
  const found = await uvDrift(at > 0 ? recordedNpm(await recorded(file)) : fetcher);
  for (const line of found.problems) console.log(`::error::${line}`);
  if (!found.problems.length)
    console.log(`wasi-uv ${found.uv} pins wasix-python ${found.pin}, the catalog's offer`);
  if (argv.includes('--issue')) await alert(found);
  exit(found.problems.length ? 1 : 0);
}
