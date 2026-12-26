import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { after, test } from 'node:test';
import { actPackage, run, screen, shows } from './bios.mjs';
import { CANDIDATE, PUBLISHED } from './candidate.mjs';
import { act, chrome, onlyPublished, reaches, registry, start } from './candidate-app.mjs';
import { session, sh, wrong } from './candidate-python.mjs';

after(() => chrome.close());

const CHANGED = {
  'after wait os.kill 0': /^ProcessLookupError/,
  'after wait os.kill 15': /^ProcessLookupError/,
  'after wait os.kill 9': /^ProcessLookupError/,
  'after waitpid os.kill 0': /^ProcessLookupError/,
  'waitpid(-1, WNOHANG) running': /^\(0, 0\)$/,
  'waitpid(-1, WNOHANG) one ended one running': /^\(True, \(0, 0\), -9\)$/,
  'kill absent': /^ProcessLookupError/,
  'kill absent 0': /^ProcessLookupError/,
  'killpg absent': /^ProcessLookupError/,
};

async function calls(page, what, python) {
  await page.evaluate(
    async (script) => {
      const client = await globalThis.sliccKernelClient();
      await client.fs.writeFile('/tmp/probe.py', script);
    },
    await readFile(new URL('fixtures/candidate/probe.py', import.meta.url), 'utf8')
  );
  const { out } = await sh(page, `${python} /tmp/probe.py`);
  console.log(`candidate: calls, ${what}, ${python}\n${out}`);
  assert.match(out, /^probe finished$/m);
  const lines = out.replace(/\/tmp\/tmp\w+/g, 'TMP').split('\n');
  return new Map(lines.filter((l) => l.includes(' | ')).map((l) => l.split(' | ')));
}

async function allCalls(page, what) {
  return [await calls(page, what, 'python3'), await calls(page, what, 'PYTHON_FORK=true python3')];
}

function onlyChanged(before, after) {
  const other = [...after].filter(([name, said]) =>
    CHANGED[name] ? !CHANGED[name].test(said) : name !== 'fork, kill' && before.get(name) !== said
  );
  assert.deepEqual(
    other.map(([name, said]) => `${name}: ${before.get(name)} -> ${said}`),
    []
  );
}

test(`Update moves Python ${PUBLISHED} to ${CANDIDATE}: a venv from before keeps working, and pytest, -X dev, venv, pip and HTTPS work`, {
  timeout: 40 * 60 * 1000,
}, async (t) => {
  await onlyPublished();
  const page = await start(t);
  await reaches(page, 'python', 'available');
  assert.equal((await act(page, 'python', 'install')).version, PUBLISHED);
  const before = await allCalls(page, PUBLISHED);
  const kept = await sh(
    page,
    'python3 -m venv kept && kept/bin/pip install -q --disable-pip-version-check six && kept/bin/python -c "import six; print(six.__version__)"'
  );
  assert.equal(kept.status, 0, kept.out);
  await run(
    page,
    `clear; rm -f /tmp/stop; python3 -c "import os, time; [time.sleep(0.2) for _ in iter(lambda: os.path.exists('/tmp/stop'), True)]; import colorsys; print('ran', 40 + 2)" > /tmp/ran 2>&1 &`
  );

  registry.docs.clear();
  assert.equal(await actPackage(page, 'python', 'refresh'), 'ok');
  await reaches(page, 'python', 'outdated');
  const updated = await act(page, 'python', 'update');
  assert.deepEqual([updated.version, updated.state], [CANDIDATE, 'installed']);
  assert.equal(updated.warnings, undefined);
  const through = await sh(
    page,
    'touch /tmp/stop; for i in $(seq 100); do [ -s /tmp/ran ] && break; sleep 0.2; done; cat /tmp/ran'
  );
  console.log(`candidate: a Python running through the update: ${through.out.slice(-400)}`);
  const still = await sh(
    page,
    'kept/bin/python -c "import six, sys; print(six.__version__, sys.prefix)"; kept/bin/pip --version'
  );
  console.log(`candidate: the venv from before: ${still.status} ${still.out}`);
  assert.equal(still.status, 0, still.out);
  const now = await allCalls(page, CANDIDATE);
  for (const [index, seen] of now.entries()) onlyChanged(before[index], seen);
  assert.deepEqual(wrong(await session(page, CANDIDATE)), []);

  await run(page, 'clear; cd /home; venv/bin/pytest suite; echo "typed $((40 + $?))"; cd');
  await shows(page, 'typed 4', 5 * 60 * 1000);
  const text = await screen(page);
  assert.match(text, /1 failed, 1 passed/);
  assert.match(text, /typed 41/);
  await page.reload();
  await page.until(() => typeof globalThis.sliccKernelClient === 'function');
  await reaches(page, 'python', 'installed');
  const reloaded = await sh(
    page,
    "python3 -X dev -c 'print(1)' && venv/bin/pytest -q suite -k right"
  );
  assert.match(reloaded.out, /1 passed/, reloaded.out);
  assert.deepEqual(page.errors, []);
});
