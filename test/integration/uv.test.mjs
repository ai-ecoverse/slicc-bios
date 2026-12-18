import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { actPackage, boot } from './bios.mjs';
import { offered } from './catalog.mjs';
import { launch } from './chrome.mjs';
import { fakePypi, SIX } from './fake-pypi.mjs';
import { differs, PYTHON, UV, uvDoc } from './uv-fixture.mjs';

const chrome = await launch({ timeout: 120000, intercept: [] });
const pypi = await fakePypi(chrome.cdp);
after(() => chrome.close());

const RUN = 5 * 60 * 1000;
const upstream = (version) => version.split('-')[0];
const literal = (text) => text.replaceAll('.', '\\.');

const row = (page, id) =>
  page.evaluate(
    (id) =>
      document
        .querySelector('slicc-app')
        .model.updates.packages()
        .find((item) => item.id === id),
    id
  );

async function sh(page, script) {
  await page.evaluate((script) => {
    window.uvRan = undefined;
    globalThis
      .sliccKernelClient()
      .then((client) => client.run(['bash', '-c', script], { cwd: '/home' }))
      .then(
        ({ status, stdout, stderr }) => ({ status, out: `${stdout ?? ''}${stderr ?? ''}` }),
        (error) => ({ status: null, out: error.message })
      )
      .then((ran) => {
        window.uvRan = ran;
      });
  }, script);
  const ran = await page
    .within(RUN, () => window.uvRan)
    .catch((error) => {
      throw new Error(`${script}\nnever finished: ${error.message}`);
    });
  return { ...ran, said: `${script}\nexited ${ran.status}:\n${ran.out}` };
}

test('the catalog’s uv installs next to the catalog’s Python as one Python: uv and uvx run, uv finds only that Python, and uv venv && uv pip install fetch six from PyPI through the kernel’s proxy', {
  timeout: 30 * 60 * 1000,
}, async (t) => {
  const [uvAt, pythonAt] = await Promise.all([offered(UV), offered(PYTHON)]);
  const doc = await uvDoc(uvAt);
  assert.equal(doc.dependencies?.[PYTHON], pythonAt, differs(doc, pythonAt));
  const page = await chrome.page(t);
  await page.init('() => { globalThis.sliccKernelDebug = true; }');
  await boot(page);
  await page.within(
    300000,
    () =>
      document
        .querySelector('slicc-app')
        .model.updates.packages()
        .find((item) => item.id === 'uv')?.state === 'available'
  );
  const result = await actPackage(page, 'uv', 'install', {
    budget: 14 * 60 * 1000,
    stall: 8 * 60 * 1000,
  });
  assert.equal(result, 'ok', (await row(page, 'uv'))?.log);
  const [python, uv] = [await row(page, 'python'), await row(page, 'uv')];
  assert.deepEqual([python.state, python.version], ['installed', pythonAt]);
  assert.deepEqual([uv.state, uv.version, uv.commands], ['installed', uvAt, ['uv', 'uvx']]);
  assert.equal(uv.warnings, undefined);

  const versions = await sh(page, 'uv --version && uvx --version');
  assert.equal(versions.status, 0, versions.said);
  assert.match(versions.out, new RegExp(`^uv ${literal(upstream(uvAt))}\\b`, 'm'), versions.said);
  assert.match(versions.out, new RegExp(`^uvx ${literal(upstream(uvAt))}\\b`, 'm'), versions.said);

  const found = await sh(page, 'uv python find && uv python list --only-installed');
  assert.equal(found.status, 0, found.said);
  assert.match(found.out, /^\/usr\/bin\/python3?$/m, found.said);
  const listed = [...new Set(found.out.match(/cpython-\d+\.\d+\.\d+/g) ?? [])];
  assert.deepEqual(listed, [`cpython-${upstream(pythonAt)}`], found.said);

  const installed = await sh(
    page,
    `export UV_NO_PROGRESS=1; rm -rf /home/uvdemo && mkdir /home/uvdemo && cd /home/uvdemo && uv venv && uv pip install six==${SIX.version} && uv run python -c 'import platform, six; print("six", six.__version__, "on", platform.python_version())'`
  );
  assert.equal(installed.status, 0, installed.said);
  assert.match(
    installed.out,
    new RegExp(`^six ${literal(SIX.version)} on ${literal(upstream(pythonAt))}$`, 'm'),
    installed.said
  );
  for (const url of [SIX.index, SIX.wheel])
    assert.ok(pypi.asked.includes(`GET ${url}`), `${url}:\n${pypi.asked.join('\n')}`);

  const pythons = await sh(
    page,
    `cd "$PNPM_HOME/global/v11" && echo "locked [$(grep -ho "'${PYTHON}@[^']*'" */pnpm-lock.yaml | sort -u | tr '\\n' ' ')]" && echo "copies [$(find . -path '*/${PYTHON}/package.json' -exec jq -r .version {} + | sort -u | tr '\\n' ' ')]"`
  );
  assert.equal(pythons.status, 0, pythons.said);
  assert.ok(pythons.out.includes(`locked ['${PYTHON}@${pythonAt}' ]`), pythons.said);
  assert.ok(pythons.out.includes(`copies [${pythonAt} ]`), pythons.said);
  assert.deepEqual(page.errors, []);
});
