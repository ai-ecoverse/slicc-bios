import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { actPackage } from './bios.mjs';
import { CANDIDATE, PACKAGE, PUBLISHED } from './candidate.mjs';
import {
  act,
  chrome,
  extra,
  onlyPublished,
  REGISTRY,
  reaches,
  registry,
  row,
  start,
} from './candidate-app.mjs';
import { sh } from './candidate-python.mjs';
import { fakeRelease } from './fake-npm.mjs';

const UV = '@ai-ecoverse/wasi-uv';
after(() => chrome.close());

const copies = `cd "$PNPM_HOME/global/v11" && find . -path '*/${PACKAGE}/package.json' -exec jq -r .version {} + | sort -u | tr '\\n' ' '`;

async function repin(from) {
  const next = from.replace(/-(\d+)$/, (_, build) => `-${Number(build) + 1}`);
  const release = await fakeRelease({
    name: UV,
    from,
    version: next,
    repository: 'https://github.com/ai-ecoverse/homescoop',
    dependencies: { [PACKAGE]: CANDIDATE },
  });
  release.workflow.path = '.github/workflows/ladder-build.yml';
  extra.serve = async (url) => {
    const path = decodeURIComponent(new URL(url).pathname);
    if (path === `/${UV}/${next}`) return release.serve(`${REGISTRY}${UV}/latest`);
    return release.serve(url);
  };
  return next;
}

async function pytest(page, what) {
  const suite = await sh(
    page,
    'export UV_NO_PROGRESS=1; mkdir -p uvdemo && cd uvdemo && printf \'def test_right():\\n    assert True\\n\\n\\ndef test_wrong():\\n    assert False\\n\' > test_two.py && uv venv --clear && uv pip install pytest && uv run --no-project pytest; echo "pytest exit $?"'
  );
  console.log(`candidate: pytest through ${what}: ${suite.out.replace(/\s+/g, ' ').slice(-500)}`);
  assert.match(suite.out, /1 failed, 1 passed[\s\S]*pytest exit 1$/m);
}

test(`uv next to Python ${CANDIDATE}: as published today, and once it asks for ${CANDIDATE}`, {
  timeout: 40 * 60 * 1000,
}, async (t) => {
  registry.docs.clear();
  extra.serve = null;
  const page = await start(t);
  await reaches(page, 'python', 'available');
  assert.equal((await act(page, 'python', 'install')).version, CANDIDATE);
  const today = await row(page, 'uv');
  console.log(
    `candidate: uv today: ${JSON.stringify({ state: today.state, offered: today.offered, withheld: today.withheld, warnings: today.warnings })}`
  );
  const said = await actPackage(page, 'uv', 'install', {
    budget: 14 * 60 * 1000,
    stall: 8 * 60 * 1000,
  });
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

  const next = await repin(uv.version ?? uv.offered);
  if (uv.state === 'installed') {
    assert.equal(await actPackage(page, 'uv', 'refresh'), 'ok');
    await reaches(page, 'uv', 'outdated');
    await act(page, 'uv', 'update');
  } else await act(page, 'uv', 'install');
  assert.equal((await row(page, 'uv')).version, next);
  const after = await sh(page, copies);
  console.log(`candidate: copies once uv asks for ${CANDIDATE}: [${after.out}]`);
  assert.equal(after.out.trim(), CANDIDATE);
  await pytest(page, `uv ${next}`);
  assert.deepEqual(page.errors, []);
});

const seen = async (page, what) => {
  const [python, uv, found, says] = [
    await row(page, 'python'),
    await row(page, 'uv'),
    await sh(page, copies),
    await sh(
      page,
      'uv --version; python3 --version; python3 -c "import os; os.kill(900000, 0)" 2>&1 | tail -1; uv python find; uv python list --only-installed'
    ),
  ];
  const brief = ({ log, ...rest }) => JSON.stringify(rest);
  console.log(
    `candidate: ${what}: python ${brief(python)}\nuv ${brief(uv)}\ncopies [${found.out}]\n${says.out}\nlog python: ${python.log?.slice(-1500)}`
  );
  return { python, uv, copies: found.out.trim() };
};

test(`uv from before next to an update of only Python ${PUBLISHED} to ${CANDIDATE}, and uv’s own update after it`, {
  timeout: 40 * 60 * 1000,
}, async (t) => {
  extra.serve = null;
  await onlyPublished();
  const page = await start(t);
  await reaches(page, 'python', 'available');
  assert.equal((await act(page, 'python', 'install')).version, PUBLISHED);
  await act(page, 'uv', 'install');
  const both = await seen(page, 'both as published');
  assert.equal(both.copies, PUBLISHED);
  const made = await sh(
    page,
    `export UV_NO_PROGRESS=1; mkdir -p uvkept && cd uvkept && uv venv && uv pip install six && uv run --no-project python -c 'import six; print("six", six.__version__)'`
  );
  assert.match(made.out, /^six 1\./m, made.out);

  registry.docs.clear();
  assert.equal(await actPackage(page, 'python', 'refresh'), 'ok');
  await reaches(page, 'python', 'outdated');
  await seen(page, 'before the update');
  await act(page, 'python', 'update');
  const between = await seen(page, 'only Python updated');
  assert.deepEqual([between.python.version, between.uv.state], [CANDIDATE, 'installed']);
  const kept = await sh(
    page,
    `cd uvkept && uv run --no-project python -c 'import six; print("six", six.__version__)'`
  );
  console.log(`candidate: uv’s venv from before: ${kept.status} ${kept.out}`);
  assert.match(kept.out, /^six 1\./m, kept.out);
  await pytest(page, 'uv from before');

  const next = await repin(between.uv.version);
  assert.equal(await actPackage(page, 'uv', 'refresh'), 'ok');
  await reaches(page, 'uv', 'outdated');
  assert.equal((await act(page, 'uv', 'update')).version, next);
  const last = await seen(page, 'uv updated too');
  assert.equal(last.copies, CANDIDATE);
  assert.deepEqual(page.errors, []);
});
