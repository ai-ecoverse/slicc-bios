import assert from 'node:assert/strict';

export class SetupFailure extends Error {
  constructor(stage) {
    super();
    this.stage = stage;
  }
}

export function requires(condition, stage) {
  if (!condition) throw new SetupFailure(stage);
}

export async function setupStep(stage, work) {
  try {
    return await work();
  } catch {
    throw new SetupFailure(stage);
  }
}

async function timed(work, ms) {
  let timer;
  try {
    return await Promise.race([
      work.catch(() => 'unavailable'),
      new Promise((resolve) => {
        timer = setTimeout(resolve, ms, 'watchdog');
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

async function guest({ command, config, name, variable }) {
  const client = await globalThis.sliccKernelClient();
  try {
    const run = (argv) => client.run(argv, { cwd: '/home' });
    const file = '/tmp/native-provider.toml';
    const jerk = (args) => run(['/usr/bin/jerk', ...args]);
    if (command === 'setup') {
      await client.fs.writeFile(file, new TextEncoder().encode(config));
      const clean = await run(['bash', '-c', `test -z "\${${variable}+set}"`]);
      if (clean.status !== 0) return 'env-not-clear';
      const install = await run(['pnpm', 'add', '-g', '@ai-ecoverse/slicc-jerk@1.11.6']);
      return install.status === 0 ? 'installed' : 'install-failed';
    }
    if (command === 'version') {
      const bytes = await client.fs.readFile('/usr/bin/jerk');
      const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)).toHex();
      if (digest !== '53620d804282aee79331477c37a5f02d36566fa5dfdc8da1fd747634c5cfa03e')
        return 'wrong-image';
      const result = await jerk(['--version']);
      return result.status === 0 && result.stdout.trim() === 'jerk 1.11.6'
        ? '1.11.6'
        : 'wrong-version';
    }
    if (command === 'alive')
      return (await run(['bash', '-c', 'exit 17'])).status === 17 ? 'answered' : 'unavailable';
    if (command === 'list') {
      const result = await jerk(['--config', file, name, 'list', '--json']);
      if (result.status !== 0) return 'unavailable';
      const { items } = JSON.parse(result.stdout);
      if (!Array.isArray(items)) return 'unavailable';
      if (!items.length) return 'absent';
      return items.length === 1 &&
        items[0]?.source === 'sealed' &&
        items[0].name === variable &&
        typeof items[0].state === 'string' &&
        items[0].state !== 'removed'
        ? 'present'
        : 'unavailable';
    }
    if (command !== 'create') return 'unavailable';
    const result = await jerk(['--config', file, name, 'create']);
    if (result.status === 0) return 'exit-zero';
    if (!Number.isInteger(result.status)) return 'unavailable';
    if (result.status === 1 && /\bstate mismatch\b/.test(result.stderr)) return 'state-rejected';
    if (result.status === 1 && /\btimed out waiting for sign-in\b/.test(result.stderr))
      return 'exit-timeout';
    return 'exit-nonzero';
  } catch {
    return 'unavailable';
  } finally {
    void Promise.resolve(client.close()).catch(() => {});
  }
}

export async function exerciseReceipt(context, page, fixture, onRoute, mark) {
  const command = (name, ms) =>
    timed(
      page.evaluate(guest, {
        command: name,
        config: fixture.config,
        name: fixture.name,
        variable: fixture.variable,
      }),
      ms
    );
  const setup = await command('setup', 180000);
  mark(`setup-${setup}`);
  assert.equal(setup, 'installed');
  const version = await command('version', 30000);
  mark(`jerk-${version}`);
  assert.equal(version, '1.11.6');
  const baseline = await command('alive', 20000);
  mark(`baseline-${baseline}`);
  assert.equal(baseline, 'answered');
  const list = async (when) => {
    const outcome = await command('list', 20000);
    const presence = ['present', 'absent'].includes(outcome) ? outcome : 'unavailable';
    mark(`${when}-${presence}`);
    return presence;
  };
  assert.equal(await list('before'), 'absent');
  let tab = 'unseen';
  context.on('page', (opened) => {
    let matched = false;
    const track = () => {
      if (URL.parse(opened.url())?.origin !== fixture.confirmOrigin) return;
      matched = true;
      tab = 'open';
    };
    track();
    opened.on('framenavigated', track);
    opened.on('close', () => {
      if (matched) tab = 'closed';
    });
  });
  await setupStep('route-recheck', async () => assert.equal(await onRoute(), true));
  mark('create-submitted');
  const exit = await command('create', fixture.timeoutMs + 60000);
  mark(`create-${exit}`);
  const [, alive] = await Promise.all([list('after'), command('alive', 20000)]);
  mark(`guest-${alive}`);
  mark(`tab-${tab}`);
  await setupStep('route-recheck', async () => assert.equal(await onRoute(), true));
}
