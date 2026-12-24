import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { download } from '../../node_modules/@ai-ecoverse/slicc-shared-web/harness/cdn.mjs';
import { actPackage, boot, run, screen, shows } from './bios.mjs';
import { CANDIDATE, PACKAGE, PUBLISHED } from './candidate.mjs';
import { session, sh, wrong } from './candidate-python.mjs';
import { launch } from './chrome.mjs';
import { fakeCatalog } from './fake-catalog.mjs';
import { fakeRelease } from './fake-npm.mjs';

const REGISTRY = 'https://registry.npmjs.org/';
const UV = '@ai-ecoverse/wasi-uv';
const BUDGET = { budget: 14 * 60 * 1000, stall: 8 * 60 * 1000 };

let repinned = null;
const chrome = await launch({ timeout: 120000, intercept: [] });
const registry = await fakeCatalog(
  chrome.cdp,
  async (url) => (await repinned?.(url)) ?? download(url)
);
after(() => chrome.close());

const row = (page, id) =>
  page.evaluate(
    (id) =>
      document
        .querySelector('slicc-app')
        .model.updates.packages()
        .find((item) => item.id === id),
    id
  );

async function reaches(page, id, state) {
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await page
    .within(
      5 * 60 * 1000,
      ([id, state]) =>
        document
          .querySelector('slicc-app')
          .model.updates.packages()
          .find((item) => item.id === id)?.state === state,
      [id, state]
    )
    .catch(async (error) => {
      throw new Error(`${id} never ${state}: ${JSON.stringify(await row(page, id))} ${error}`);
    });
}

async function act(page, id, action) {
  const said = await actPackage(page, id, action, BUDGET);
  assert.equal(said, 'ok', (await row(page, id))?.log);
  return row(page, id);
}

async function start(t) {
  const page = await chrome.page(t);
  await page.init('() => { globalThis.sliccKernelDebug = true; }');
  await boot(page);
  return page;
}

async function onlyPublished() {
  const all = JSON.parse(await download(`${REGISTRY}${PACKAGE}`));
  delete all.versions[CANDIDATE];
  delete all.time[CANDIDATE];
  all['dist-tags'].latest = PUBLISHED;
  for (const name of [PACKAGE, PACKAGE.replace('/', '%2F'), PACKAGE.replace('/', '%2f')])
    registry.docs.set(`${REGISTRY}${name}`, JSON.stringify(all));
  registry.docs.set(`${REGISTRY}${PACKAGE}/latest`, JSON.stringify(all.versions[PUBLISHED]));
}

test(`Update moves Python ${PUBLISHED} to ${CANDIDATE}: a venv from before keeps working, and pytest, -X dev, venv, pip and HTTPS work`, {
  timeout: 40 * 60 * 1000,
}, async (t) => {
  await onlyPublished();
  const page = await start(t);
  await reaches(page, 'python', 'available');
  assert.equal((await act(page, 'python', 'install')).version, PUBLISHED);
  const before = await session(page, PUBLISHED);
  console.log(`candidate: wrong with ${PUBLISHED}: ${JSON.stringify(wrong(before))}`);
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

const copies = `cd "$PNPM_HOME/global/v11" && find . -path '*/${PACKAGE}/package.json' -exec jq -r .version {} + | sort -u | tr '\\n' ' '`;

test(`uv next to Python ${CANDIDATE}: as published today, and once it asks for ${CANDIDATE}`, {
  timeout: 40 * 60 * 1000,
}, async (t) => {
  registry.docs.clear();
  const page = await start(t);
  await reaches(page, 'python', 'available');
  assert.equal((await act(page, 'python', 'install')).version, CANDIDATE);
  const today = await row(page, 'uv');
  console.log(
    `candidate: uv today: ${JSON.stringify({ state: today.state, offered: today.offered, withheld: today.withheld, warnings: today.warnings })}`
  );
  const said = await actPackage(page, 'uv', 'install', BUDGET);
  const [uv, pythons, version] = [
    await row(page, 'uv'),
    await sh(page, copies),
    await sh(
      page,
      'uv --version; python3 --version; python3 -X dev -c "print(1)"; uv python list --only-installed'
    ),
  ];
  console.log(
    `candidate: uv ${uv.version} with ${CANDIDATE}: ${said}, ${uv.state}, warnings ${JSON.stringify(uv.warnings)}, copies [${pythons.out}], ${version.out.replace(/\s+/g, ' ')}`
  );

  const from = uv.version ?? uv.offered;
  const next = from.replace(/-(\d+)$/, (_, build) => `-${Number(build) + 1}`);
  const release = await fakeRelease({
    name: UV,
    from,
    version: next,
    repository: 'https://github.com/ai-ecoverse/homescoop',
    dependencies: { [PACKAGE]: CANDIDATE },
  });
  release.workflow.path = '.github/workflows/ladder-build.yml';
  repinned = async (url) => {
    const path = decodeURIComponent(new URL(url).pathname);
    if (path === `/${UV}/${next}`) return release.serve(`${REGISTRY}${UV}/latest`);
    return release.serve(url);
  };
  if (uv.state === 'installed') {
    await reaches(page, 'uv', 'outdated');
    await act(page, 'uv', 'update');
  } else await act(page, 'uv', 'install');
  assert.equal((await row(page, 'uv')).version, next);
  const after = await sh(page, copies);
  console.log(`candidate: copies once uv asks for ${CANDIDATE}: [${after.out}]`);
  assert.equal(after.out.trim(), CANDIDATE);
  const suite = await sh(
    page,
    'export UV_NO_PROGRESS=1; mkdir -p uvdemo && cd uvdemo && printf \'def test_right():\\n    assert True\\n\\n\\ndef test_wrong():\\n    assert False\\n\' > test_two.py && uv venv && uv pip install pytest && uv run --no-project pytest; echo "pytest exit $?"'
  );
  console.log(`candidate: pytest through uv: ${suite.out.replace(/\s+/g, ' ').slice(-500)}`);
  assert.match(suite.out, /1 failed, 1 passed[\s\S]*pytest exit 1$/);
  assert.deepEqual(page.errors, []);
});
