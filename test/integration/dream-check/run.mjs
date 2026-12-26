import { mkdirSync } from 'node:fs';
import { argv, env, exit } from 'node:process';
import { fileURLToPath } from 'node:url';
import { launch } from '@ai-ecoverse/slicc-shared-web/harness';
import { page } from '../../../node_modules/@ai-ecoverse/slicc-shared-web/harness/page.mjs';
import { check } from './check.mjs';
import { LIMITS, MODEL, meter, unseen } from './meter.mjs';
import { FOLDER, publish, removed, summary, tell, workDir } from './report.mjs';
import { secret } from './secret.mjs';

const MINUTES = 40;

async function tab({ cdp, url }) {
  const sessions = new Map();
  const off = cdp.on(({ method, params }) => {
    if (method === 'Target.attachedToTarget')
      sessions.set(params.targetInfo.targetId, params.sessionId);
  });
  const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' });
  for (const end = Date.now() + 30_000; !sessions.has(targetId); ) {
    if (Date.now() > end) throw new Error('Chrome never attached to the tab');
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  off();
  const own = { send: cdp.send, on: cdp.on, target: () => undefined };
  return page(own, { sessionId: sessions.get(targetId), targetId }, { url }, 60_000);
}

const late = (minutes) =>
  new Promise((_, reject) => {
    setTimeout(
      () => reject(new Error(`it took over ${minutes} minutes`)),
      minutes * 60_000
    ).unref();
  });

export async function run({
  address,
  commit,
  kind,
  key,
  dir = FOLDER,
  minutes = MINUTES,
  log = console.log,
  intercepted = () => ({}),
  ...more
}) {
  const guard = secret(key);
  const keyTrouble = [];
  const say = (text) => {
    const cleaned = guard.clean(String(text));
    if (cleaned !== String(text)) keyTrouble.push('The key was in the output; it was taken out.');
    log(cleaned);
  };
  const limits = LIMITS[kind];
  if (!limits) throw new Error(`${kind} is neither long nor short`);
  const report = { problems: [], dreams: [], facts: [], files: {} };
  const work = workDir();
  const temporary = env.TMPDIR;
  const started = new Date().toISOString();
  let seen = unseen();
  let chrome = null;
  let metered = null;
  mkdirSync(work, { recursive: true });
  env.TMPDIR = work;
  try {
    chrome = await launch({ coverage: [], extension: false, headless: true, profile: false });
    metered = await meter(chrome.cdp, { limits, ...(await intercepted(chrome.cdp)) });
    seen = metered.seen;
    const opened = await tab(chrome);
    const checking = check({
      page: opened,
      meter: metered,
      address,
      commit,
      kind,
      key,
      say,
      report,
      ...more,
    });
    checking.catch(() => {});
    await Promise.race([checking, metered.stopped, late(minutes)]);
  } catch (error) {
    report.problems.push(guard.clean(String(error.message)));
  } finally {
    await metered?.read();
    await chrome?.close().catch(() => {});
    if (temporary === undefined) delete env.TMPDIR;
    else env.TMPDIR = temporary;
  }
  if (!(await removed(work))) keyTrouble.push('The browser’s profile couldn’t be deleted.');
  const { problems, dreams, facts: told, files } = report;
  const ran = { address, commit, kind, model: MODEL, started, limits, seen };
  const facts = { ...ran, dreams, told, problems };
  const texts = Object.fromEntries(
    Object.entries({ ...files, 'report.json': facts }).map(([name, value]) => [
      name,
      name.endsWith('.txt') ? value.join('\n') : `${JSON.stringify(value, null, 2)}\n`,
    ])
  );
  const leaking = publish(texts, guard, dir);
  if (leaking.length)
    keyTrouble.push(`The key was in the report (${leaking.join(', ')}); nothing of it was kept.`);
  const text = guard.clean(summary({ ...facts, keyTrouble: [...new Set(keyTrouble)] }));
  return { ...facts, keyTrouble, summary: text, ok: !problems.length && !keyTrouble.length };
}

if (argv[1] === fileURLToPath(import.meta.url)) {
  const key = env.AWS_BEARER_TOKEN_BEDROCK;
  delete env.AWS_BEARER_TOKEN_BEDROCK;
  const { clean } = secret(key);
  for (const level of ['log', 'info', 'warn', 'error']) {
    const write = console[level];
    console[level] = (...said) => write(clean(said.map(String).join(' ')));
  }
  process.on('uncaughtException', (error) => {
    console.error(error.stack ?? error);
    exit(1);
  });
  const { ADDRESS: address, COMMIT: commit, RUN: kind } = env;
  const { summary: text, ok, keyTrouble } = await run({ address, commit, kind, key });
  tell(text);
  for (const reason of keyTrouble) console.log(`::error::${reason}`);
  exit(ok ? 0 : 1);
}
