import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { mock, test } from 'node:test';
import { pnpm, pnpmAs, useKernelFiles } from '../../src/seed/update.js';
import { createUpdates } from '../../src/seed/updates.js';

const VERSIONS = ['12.9.1', '12.29.0'];
const recorded = Object.fromEntries(
  await Promise.all(
    VERSIONS.map(async (version) => {
      const file = new URL(`fixtures/pnpm-events/${version}.json`, import.meta.url);
      return [version, JSON.parse(await readFile(file, 'utf8'))];
    })
  )
);
const both = (name, check) => {
  for (const version of VERSIONS)
    test(`pnpm ${version}: ${name}`, (t) => check(recorded[version], t, version));
};

const whole = ({ stderr }) => [stderr.join('\n')];
const byLine = (run) => whole(run)[0].match(/[^\n]*\n|[^\n]+$/g) ?? [];
const by = (size) => (run) =>
  Array.from({ length: Math.ceil(whole(run)[0].length / size) }, (_, i) =>
    whole(run)[0].slice(i * size, (i + 1) * size)
  );

async function play(run, chunks = byLine) {
  const reports = [];
  const kernel = {
    async run(_, { onStderr }) {
      for (const chunk of chunks(run)) onStderr(chunk);
      return { status: run.status };
    },
  };
  const argv = ['pnpm', 'install'];
  const error = await pnpm(kernel, '/opt/demo', (step) => reports.push(step), '2.0.0', argv).then(
    () => null,
    (failure) => failure
  );
  return { reports, error, log: error?.log ?? reports.at(-1).log };
}

const lines = (log) => log.split('\n').filter(Boolean);
const sorted = (list) => [...list].sort((a, b) => a - b);

both(
  'an install shows bytes while it downloads, then its links, and a readable log',
  async (runs) => {
    const { reports, log } = await play(runs.install);
    assert.deepEqual(reports[0], { progress: null, log: '' });
    const bytes = reports.flatMap(({ progress }) => (progress?.bytes ? [progress] : []));
    assert.ok(bytes.length >= 6, JSON.stringify(bytes));
    for (const { phase, total, bytes: got } of bytes)
      assert.deepEqual([phase, total <= 3, got.total], ['download', true, 8391460]);
    const done = bytes.map((progress) => progress.bytes.done);
    assert.deepEqual(done, sorted(new Set(done)), 'every report moves the bar forward');
    assert.deepEqual([done[0], done.at(-1)], [0, 8391460]);
    assert.deepEqual(reports.at(-1).progress, { phase: 'link', done: 3, total: 3 });
    const downloading = lines(log).filter((line) => line.startsWith('Downloading '));
    assert.equal(downloading[0], 'Downloading @big/one@1.0.0: 0.00 B/8.39 MB');
    assert.equal(downloading.at(-1), 'Downloading @big/one@1.0.0: 8.39 MB/8.39 MB, done');
    const rest = lines(log).filter((line) => !line.startsWith('Downloading '));
    assert.match(rest.pop(), /^Done in [\d.]+s$/);
    assert.deepEqual(rest, [
      'Packages: +3',
      'Progress: resolved 3, reused 0, downloaded 3, added 3, done',
      'dependencies:',
      '+ @big/one 1.0.0',
      '+ small-b 1.0.0',
    ]);
  }
);

const FAILURES = {
  missing: [
    /ERR_PNPM_TARBALL_\w+[\s\S]*Tarball server returned HTTP 404 for https:\/\/registry\.npmjs\.org\/small-/,
    "Couldn't download the agent 2.0.0: the registry doesn't have it (404). Retry later.",
  ],
  unmatched: [
    /ERR_PNPM_NO_MATCHING_VERSION[\s\S]*No matching version found for small-\s*a@9\.9\.9/,
    "Couldn't download the agent 2.0.0: the registry doesn't have it (404). Retry later.",
  ],
  damaged: [
    /ERR_PNPM_TARBALL_\w+[\s\S]*Failed to verify the integrity of https:[\s\S]*Integrity check failed/,
    "Couldn't install the agent 2.0.0: the download was damaged. Retry.",
  ],
  offline: [
    /ERR_PNPM_RESOLVING_NPM_RESOLVER_NETWORK_ERROR[\s\S]*Failed to fetch metadata from\s/,
    /^Couldn't download the agent 2\.0\.0: the registry wasn't reachable( \(ECONNREFUSED\))?\. Retry, or check the network\.$/,
  ],
  script: [
    /ERR_PNPM_EXECUTOR_LIFECYCLE_SCRIPT_FAILED[\s\S]*scripted-e@1\.0\.0 install: `echo installing; echo oops >&2; exit 3`\s+exited with exit status: 3/,
    "Couldn't install the agent 2.0.0: pnpm stopped with an error, shown in the install log. Retry.",
  ],
};

for (const [name, [reason, told]] of Object.entries(FAILURES))
  both(
    `a failed install (${name}) keeps pnpm’s reason in the error, the log and the row`,
    async (runs) => {
      const { error } = await play(runs[name]);
      assert.match(error.message, reason);
      assert.ok(error.log.trimEnd().endsWith(error.message), error.log);
      assert.equal(error.to, '2.0.0');
      assert.doesNotMatch(error.log, /\{"|"pnpm:/);
      const updates = createUpdates();
      updates.fail('agent', error);
      const row = updates.list().find(({ id }) => id === 'agent');
      if (typeof told === 'string') assert.equal(row.error, told);
      else assert.match(row.error, told);
      assert.equal(row.log, error.log);
    }
  );

both(
  'a retried download says why and when pnpm tries again, and a script’s output is in the log',
  async (runs) => {
    const damaged = await play(runs.damaged);
    assert.match(
      damaged.log,
      /^\[WARN\] GET https:\S+small-a-1\.0\.0\.tgz error \(Failed to verify the integrity of [\s\S]*?\) — 1\nWill retry in 100ms\. 0 retries left\.$/m
    );
    const script = lines((await play(runs.script)).log);
    for (const line of [
      'scripted-e@1.0.0 install$ echo installing; echo oops >&2; exit 3',
      'scripted-e@1.0.0 install: installing',
      'scripted-e@1.0.0 install: oops',
      'scripted-e@1.0.0 install: Failed with exit code 3',
    ])
      assert.ok(script.includes(line), `${line} is not in\n${script.join('\n')}`);
  }
);

both(
  'warnings, removed packages and an install with nothing to do read as they did',
  async (runs) => {
    const warnings = lines((await play(runs.warnings)).log);
    for (const line of [
      '[WARN] deprecated old-g@1.0.0',
      '[WARN] 1 deprecated subdependencies found: deprecated-c@1.0.0',
      'info: nope-h@1.0.0 is an optional dependency that could not be resolved. Excluding it from installation.',
      '[WARN] gone-f@1.0.0 is an optional dependency that could not be fetched. Excluding it from installation.',
      '[WARN] Issues with peer dependencies found. Run "pnpm peers check" to list them.',
    ])
      assert.ok(warnings.includes(line), `${line} is not in\n${warnings.join('\n')}`);
    const change = lines((await play(runs.change)).log);
    for (const line of ['Packages: -1', '+ small-a 1.0.0', '- small-b 1.0.0'])
      assert.ok(change.includes(line), `${line} is not in\n${change.join('\n')}`);
    const same = await play(runs.same);
    assert.match(
      same.log,
      /^Lockfile passes supply-chain policies\nLockfile is up to date, resolution step is skipped\nDone in \d+ms\n$/
    );
    assert.equal(same.reports.at(-1).progress, null);
  }
);

both(
  'the log says the lockfile was up to date once the install is done, as pnpm’s own text did, so a failed one starts with its counts',
  async (runs) => {
    const locked = lines((await play(runs.locked)).log);
    const at = locked.indexOf('Lockfile is up to date, resolution step is skipped');
    assert.ok(at > locked.indexOf('Packages: +2'), locked.join('\n'));
    const missing = await play(runs.lockedMissing);
    assert.match(
      missing.log,
      /^Progress: resolved 1, reused 0, downloaded 0, added 0\n(Error: )?ERR_PNPM_TARBALL_/
    );
    assert.doesNotMatch(missing.log, /up to date/);
  }
);

both(
  'pnpm add -g lists what it added, without a package count for its own folder',
  async (runs) => {
    const said = lines((await play(runs.global)).log);
    assert.ok(said.includes('+ small-b 1.0.0'), said.join('\n'));
    assert.deepEqual(
      said.filter((line) => line.startsWith('Packages:')),
      []
    );
  }
);

both('events split anywhere across chunks give the same log and error', async (runs) => {
  for (const [name, run] of Object.entries(runs)) {
    const expected = await play(run);
    assert.ok(expected.log, name);
    for (const chunks of [whole, by(1), by(7), by(4096)]) {
      const { error, log } = await play(run, chunks);
      assert.equal(log, expected.log, name);
      assert.equal(error?.message, expected.error?.message, name);
    }
  }
});

test('lines that aren’t events stay text, and a cut, unknown or oversized event is left out, whatever comes next', async () => {
  const stderr = [
    'a warning from the kernel',
    '{ not json }',
    '{"time":1,"name":"pnpm:progr',
    '{"time":1,"name":"pnpm:request-retry"}',
    '{"time":1,"name":"constructor","message":"x"}',
    'null',
    `{"time":1,"name":"pnpm","level":"warn","message":"${'x'.repeat(3 * 1024 * 1024)}"}`,
    '{"time":2,"name":"pnpm:global","level":"warn","message":"a word of warning"}',
    '{"time":3,"name":"pnpm:global","level":"info","message":"and some news"}',
    'the end, without a newline',
  ];
  for (const chunks of [byLine, by(65536)]) {
    const { error, log } = await play({ status: 9, stderr }, chunks);
    const text = 'a warning from the kernel\n{ not json }\nnull\nthe end, without a newline';
    assert.equal(error.message, text);
    assert.ok(log.endsWith(`[WARN] a word of warning\nand some news\n${text}\n`), log.slice(-400));
    assert.doesNotMatch(log, /"name"/);
  }
  const silent = await play({ status: 9, stderr: [] });
  assert.equal(silent.error.message, 'pnpm exited with 9');
});

test('a run of 200,000 events keeps a log of at most 8 KB, asks the kernel not to keep the output, and doesn’t report every event', async () => {
  let asked = null;
  let reports = 0;
  let longest = 0;
  const kernel = {
    async run(_, options) {
      asked = options.collect;
      for (let i = 0; i < 200_000; i += 1) {
        const event = { time: i * 10, name: 'pnpm:progress', status: 'resolved' };
        options.onStderr(`${JSON.stringify(event)}\n`);
      }
      return { status: 0 };
    },
  };
  await pnpm(kernel, '/opt/demo', ({ log }) => {
    reports += 1;
    longest = Math.max(longest, log.length);
  });
  assert.equal(asked, false);
  assert.ok(longest > 4096 && longest <= 8192, `the longest log has ${longest} characters`);
  assert.ok(reports <= 200_000 / 25 + 2, `${reports} reports`);
});

const LIMIT = 10;

async function timed(t, run, last) {
  mock.timers.enable({ apis: ['setInterval', 'Date'], now: 0 });
  t.after(() => mock.timers.reset());
  let stopped = null;
  const { promise: killed, resolve: kill } = Promise.withResolvers();
  useKernelFiles({
    stop: async () => {
      stopped = Date.now();
      kill();
    },
  });
  t.after(() => useKernelFiles(null));
  const kernel = {
    async run(_, { onStderr }) {
      let at = null;
      for (const line of byLine(run).slice(0, last)) {
        const time = Number(/^\{"time":(\d+)/.exec(line)?.[1] ?? at);
        if (time > (at ?? time)) mock.timers.tick(time - at);
        at = time;
        if (stopped !== null) return { status: 143 };
        onStderr(line);
      }
      if (last === undefined) return { status: run.status };
      mock.timers.tick(LIMIT * 1000 + 5000);
      await killed;
      return { status: 143 };
    },
  };
  const argv = ['pnpm', 'install'];
  const ran = await pnpm(kernel, '/opt/demo', () => {}, null, argv, true, LIMIT).then(
    () => null,
    (error) => error
  );
  return { ran, stopped, took: Date.now() };
}

both(
  'one large tarball that takes three times the idle limit, with no file finished, keeps pnpm alive',
  async (runs, t) => {
    const { ran, stopped, took } = await timed(t, runs.slow);
    assert.deepEqual([ran, stopped], [null, null]);
    assert.ok(took > 2.5 * LIMIT * 1000, `the recorded download took ${took} ms`);
  }
);

both('the same download is stopped once its events stop', async (runs, t) => {
  const { ran, stopped } = await timed(t, runs.slow, 30);
  assert.equal(ran.message, `pnpm wrote nothing for ${LIMIT} s`);
  assert.match(ran.log, /^Downloading @big\/two@1\.0\.0: [\d.]+ MB\/6\.29 MB\n$/m);
  assert.ok(stopped > LIMIT * 1000, `stopped after ${stopped} ms`);
});

test('a user’s own copy is read from events too, as that user', async () => {
  const seen = [];
  const kernel = {
    async run(argv, { cwd, user, env, onStderr }) {
      seen.push([argv, cwd, user, env.PNPM_HOME]);
      onStderr(recorded['12.29.0'].install.stderr.join('\n'));
      return { status: 0 };
    },
  };
  const ada = { user: 'ada', home: '/home/ada', where: '/home/ada/.local/share/pnpm' };
  const reports = [];
  const report = (step) => reports.push(step);
  await pnpmAs(kernel, ada, report, '2.0.0', ['pnpm', 'add', '-g', 'x@2.0.0']);
  const argv = ['pnpm', 'add', '-g', 'x@2.0.0', '--reporter=ndjson'];
  assert.deepEqual(seen, [[argv, ada.home, 'ada', ada.where]]);
  assert.deepEqual(reports.at(-1).progress, { phase: 'link', done: 3, total: 3 });
});

test('a long install says its minutes, and names optional and dev packages as such', async () => {
  const events = [
    { name: 'pnpm:root', added: { name: 'late', version: '2.0.0', dependencyType: 'optional' } },
    { name: 'pnpm:root', removed: { name: 'early', dependencyType: 'dev' } },
    { name: 'pnpm:summary' },
    { name: 'pnpm:execution-time', startedAt: 0, endedAt: 754_321 },
  ];
  const stderr = [...events.map((event) => JSON.stringify({ time: 1, ...event })), ''];
  const { log } = await play({ status: 0, stderr });
  assert.deepEqual(lines(log), [
    'devDependencies:',
    '- early',
    'optionalDependencies:',
    '+ late 2.0.0',
    'Done in 12m 34s',
  ]);
});
