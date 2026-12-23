import { STRICT, STRICT_WORKER_POLICY } from './kernel-worker-policy.js';

const WORKER = '../node_modules/@ai-ecoverse/slicc-kernel/dist/kernel-worker.js';
const PATIENCE = 5000;
const NOTE = 'slicc-os.strict-start';
const LIMIT = 2;
const UNFINISHED = 'the last strict start didn’t finish';
const GIVEN_UP =
  'two strict starts in a row didn’t finish, so it stays until SLICC’s version changes';

function quietly(task) {
  try {
    return task();
  } catch {
    return null;
  }
}

export function strictNote(storage, release, warn = (line) => console.warn(line)) {
  let version = null;
  let failed = 0;
  let strict = false;
  const save = (open) =>
    quietly(() => storage.setItem(NOTE, JSON.stringify({ version, failed, open })));
  return {
    async take() {
      version = (await release) ?? null;
      const note = quietly(() => JSON.parse(storage.getItem(NOTE)));
      failed = note?.version === version && Number.isInteger(note.failed) ? note.failed : 0;
      if (note?.open) save(false);
      if (failed >= LIMIT) return GIVEN_UP;
      return note?.open ? UNFINISHED : null;
    },
    write() {
      strict = true;
      failed += 1;
      save(true);
    },
    until: (program) =>
      program.then(
        () => strict && quietly(() => storage.removeItem(NOTE)),
        (error) => warn(error.message)
      ),
  };
}

async function unserved(url, ask) {
  try {
    const response = await ask(url);
    void response.body?.cancel().catch(() => {});
    if (!response.ok) return `the service worker answered ${response.status}`;
    const policies = (response.headers.get('content-security-policy') ?? '').split(', ');
    return policies.includes(STRICT_WORKER_POLICY) ? null : 'the service worker sends another one';
  } catch (error) {
    return `the service worker didn’t answer: ${error.message}`;
  }
}

export async function strictWorkers(
  { WORKER_POLICY },
  note,
  {
    base = import.meta.url,
    ask = (url) => fetch(url, { signal: AbortSignal.timeout(PATIENCE) }),
    chromium = globalThis.navigator?.userAgentData !== undefined,
  } = {}
) {
  const start = performance.now();
  const worker = new URL(`${WORKER}${STRICT}`, base).href;
  const before = (reason) => {
    const asked = Math.round(performance.now() - start);
    return { policy: 'as before', reason, asked, options: {} };
  };
  const failed = await note.take();
  if (failed) return before(failed);
  if (!chromium) return before('this browser isn’t Chromium');
  if (WORKER_POLICY !== STRICT_WORKER_POLICY) return before('the kernel asks for another one');
  const reason = await unserved(worker, ask);
  if (reason) return before(reason);
  const [kernel, process, driver] = Array(3).fill(STRICT_WORKER_POLICY);
  return {
    ...before('the service worker sends it and the kernel asks for it'),
    policy: 'strict',
    options: { worker, workerPolicy: { kernel, process, driver } },
  };
}

export async function chosenWorkers(choosing, note, say = (line) => console.info(line)) {
  const start = performance.now();
  const { options, ...choice } = await choosing;
  const said = { ...choice, waited: Math.round(performance.now() - start) };
  say(
    `kernel workers: content policy ${said.policy}, ${said.reason} (asked in ${said.asked} ms, the start waited ${said.waited} ms)`
  );
  if (said.policy === 'strict') note.write();
  return { options, said };
}
