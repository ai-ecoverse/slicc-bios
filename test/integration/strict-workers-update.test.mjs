import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { after, test } from 'node:test';
import { boot, ready } from './bios.mjs';
import { launch } from './chrome.mjs';
import { noteWorkers, reaches, startsPrograms } from './strict-workers-fixture.mjs';

const chrome = await launch({ tools: false });
after(() => chrome.close());

const CHOICE = 'search === STRICT ? STRICT_WORKER_POLICY : KERNEL_WORKER_POLICY';
const current = await readFile(new URL('../../src/sw.js', import.meta.url), 'utf8');
assert.equal(current.split(CHOICE).length, 2);
const older = current.replace(CHOICE, 'KERNEL_WORKER_POLICY');
const PAGE = '/seed/strict-workers.js';
const EARLIER = 'the earlier version asks for none';
const olderPage = `export const strictWorkers = () => {};
export async function chosenWorkers() {
  const said = { policy: 'as before', reason: ${JSON.stringify(EARLIER)}, asked: 0, waited: 0 };
  return { options: {}, said };
}
`;
const ANOTHER = 'the service worker sends another one';
const UNFINISHED = 'the last strict start didn’t finish';
const SCRIPTS = '  if (!KERNEL_WORKER.test(pathname)) return response;\n';
assert.equal(current.split(SCRIPTS).length, 2);
const failing = (answer) =>
  current.replace(
    SCRIPTS,
    `${SCRIPTS}  if (search === STRICT && request.destination === 'worker') return ${answer};\n`
  );
const FAILURES = [
  { what: 'the kernel doesn’t start', answer: "failed(500, 'refused on purpose')" },
  {
    what: 'the kernel starts no program',
    answer:
      'amended(response, (headers) => headers.append("content-security-policy", "worker-src \'none\'"))',
  },
];

async function opened(t) {
  const page = await chrome.page(t);
  await noteWorkers(page);
  return page;
}

const updateWorker = (page) =>
  page.within(60000, async () => {
    const registration = await navigator.serviceWorker.getRegistration();
    globalThis.workerBefore ??= registration.active;
    if (registration.active === globalThis.workerBefore) await registration.update();
    const { active } = registration;
    return active !== globalThis.workerBefore && active?.state === 'activated';
  });

async function reload(page) {
  await page.evaluate(() => {
    globalThis.stale = true;
    location.reload();
  });
  await page.until(() => !globalThis.stale);
  await ready(page, undefined, { tools: false });
}

test('the earlier version starts its programs before, during and after the update that brings the stricter policy', async (t) => {
  chrome.overrides.set('/sw.js', older);
  chrome.overrides.set(PAGE, olderPage);
  t.after(() => chrome.overrides.clear());
  const page = await opened(t);
  await boot(page, undefined, { tools: false });
  await startsPrograms(page, 'the earlier version', EARLIER);

  chrome.overrides.delete('/sw.js');
  await updateWorker(page);
  await startsPrograms(page, 'the new service worker, without a reload', EARLIER);
  await reload(page);
  await startsPrograms(page, 'the new service worker, after a reload', EARLIER);

  chrome.overrides.delete(PAGE);
  await boot(page, undefined, { tools: false });
  await startsPrograms(page, 'the new version');
  assert.deepEqual(await reaches(page), { program: '0 refused', driver: '0 refused' });
  await reload(page);
  await startsPrograms(page, 'the new version, after a reload');
  assert.deepEqual(page.errors, []);
});

test('a page with an earlier service worker starts its programs as before, and asks for the stricter policy once the new one is there', async (t) => {
  chrome.overrides.set('/sw.js', older);
  t.after(() => chrome.overrides.clear());
  const page = await opened(t);
  await boot(page, undefined, { tools: false });
  await startsPrograms(page, 'the earlier service worker', ANOTHER);
  assert.deepEqual(await reaches(page), { program: '0 loads', driver: '0 loads' });

  chrome.overrides.delete('/sw.js');
  await updateWorker(page);
  await reload(page);
  await startsPrograms(page, 'the new service worker');
  assert.deepEqual(page.errors, []);
});

for (const { what, answer } of FAILURES)
  test(`after a strict start in which ${what}, the next start brings the programs back, and a later one is strict again`, async (t) => {
    chrome.overrides.set('/sw.js', failing(answer));
    t.after(() => chrome.overrides.clear());
    const page = await opened(t);
    await page.goto('/');
    const starts = await page.until(() => {
      const { length } = globalThis.workerPolicies();
      const done = typeof globalThis.sliccKernelClient === 'function';
      return (length > 1 || (length === 1 && done)) && length;
    });
    console.log(`worker policy, ${what}: ${starts > 1 ? 'started again by itself' : 'reloading'}`);
    if (starts === 1) await reload(page);
    else await ready(page, undefined, { tools: false });
    await startsPrograms(page, `the start after one in which ${what}`, UNFINISHED);
    assert.deepEqual(await page.evaluate(() => globalThis.workerPolicies()), [
      'strict',
      'as before',
    ]);

    chrome.overrides.delete('/sw.js');
    await updateWorker(page);
    await reload(page);
    await startsPrograms(page, 'the start after the service worker is right again');
  });
