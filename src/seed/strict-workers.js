import { STRICT, STRICT_WORKER_POLICY } from './kernel-worker-policy.js';

const WORKER = '../node_modules/@ai-ecoverse/slicc-kernel/dist/kernel-worker.js';
const PATIENCE = 5000;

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

export async function chosenWorkers(choosing, say = (line) => console.info(line)) {
  const start = performance.now();
  const { options, ...choice } = await choosing;
  const said = { ...choice, waited: Math.round(performance.now() - start) };
  say(
    `kernel workers: content policy ${said.policy}, ${said.reason} (asked in ${said.asked} ms, the start waited ${said.waited} ms)`
  );
  return { options, said };
}
