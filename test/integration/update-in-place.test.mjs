import assert from 'node:assert/strict';
import { test } from 'node:test';
import { prompt, run, screen, shows } from './bios.mjs';
import {
  bash,
  bootOlder,
  COMMAND,
  chrome,
  deploy,
  EXEC_LOOP,
  read,
  SHIPPED,
  version,
} from './update-fixture.mjs';

async function lostLoop(page, error, stopped) {
  const opfs = await page.evaluate(async () => {
    const root = await navigator.storage.getDirectory();
    const tmp = await root.getDirectoryHandle('tmp');
    const names = [];
    for await (const handle of tmp.values()) names.push(handle.name);
    return { same: await globalThis.tmpAtStart.isSameEntry(tmp), names: names.sort() };
  });
  const kept = (path) => read(page, path).catch(() => `no ${path}`);
  const loopStart = await kept('root/loop-start.txt');
  const loopEnd = `${await kept('root/loop-exit.txt')} ${await kept('root/loop-err.txt')}`;
  await run(
    page,
    `clear; echo "now: $(stat -c 'tmp %d %i' /tmp) $(ls -a /tmp | tr '\\n' ' ')"; sleep 2; echo "later: $(sh -c 'ls -a /tmp' | tr '\\n' ' ')"; echo seen-$((40 + 2))`
  );
  await shows(page, 'seen-42');
  const kernel = (page.console ?? []).filter((line) => line.includes('slicc-kernel:')).slice(0, 10);
  throw new Error(
    [
      `tmp/loop isn't in OPFS (#663): ${error.message.split('\n')[0]}`,
      `the shell after the stop: ${stopped}`,
      `the loop's exit and stderr: ${loopEnd}`,
      `the OPFS /tmp is the one from the loop's start: ${opfs.same}`,
      `OPFS /tmp: ${opfs.names.join(' ')}`,
      `the loop's mounts at its start:\n${loopStart}`,
      `the kernel's view: ${(await screen(page)).replace(/\s+/g, ' ')}`,
      `kernel console: ${kernel.join(' | ') || 'none'}`,
    ].join('\n')
  );
}

const HOLD = 'slicc-test-hold';

function holdSecond(files, name) {
  const channel = new BroadcastChannel(name);
  const opened = [];
  let letGo;
  const released = new Promise((resolve) => {
    letGo = resolve;
  });
  globalThis.releaseHold = () => letGo();
  const create = FileSystemFileHandle.prototype.createWritable;
  FileSystemFileHandle.prototype.createWritable = async function (...args) {
    const root = await navigator.storage.getDirectory();
    const path = (await root.resolve(this))?.join('/');
    if (files.includes(path) && !opened.includes(path)) {
      opened.push(path);
      if (opened.length === files.length) {
        channel.postMessage(path);
        await released;
      }
    }
    return create.apply(this, args);
  };
  return true;
}

async function installerWorker(t) {
  const href = new URL('/installer.js', chrome.url).href;
  const { targetInfos } = await chrome.cdp.send('Target.getTargets');
  const found = targetInfos.filter(({ type, url }) => type === 'shared_worker' && url === href);
  assert.equal(found.length, 1, `installer workers: ${JSON.stringify(targetInfos)}`);
  const { sessionId } = await chrome.cdp.send('Target.attachToTarget', {
    targetId: found[0].targetId,
    flatten: true,
  });
  t.after(() => chrome.cdp.send('Target.detachFromTarget', { sessionId }).catch(() => {}));
  return (expression) =>
    chrome.cdp
      .send('Runtime.evaluate', { expression, returnByValue: true }, sessionId)
      .then(({ result, exceptionDetails }) => {
        if (exceptionDetails) throw new Error(exceptionDetails.exception?.description);
        return result.value;
      });
}

test('the BIOS installer replaces a package in place while seven runs: the shell execs it in a loop and a second tab reads its files throughout', async (t) => {
  const page = await chrome.page(t);
  await bootOlder(page);
  chrome.overrides.set('/probe.html', '<!doctype html><title>probe</title>');
  const other = await page.tab();
  await other.goto('/probe.html');
  await other.evaluate((bash) => {
    window.probe = { reads: 0, missing: [] };
    const look = async () => {
      let dir = await navigator.storage.getDirectory();
      for (const part of bash.split('/')) dir = await dir.getDirectoryHandle(part);
      const names = [];
      for await (const handle of dir.values()) names.push(handle.name);
      if (!names.includes('package.json') || names.length < 2) {
        throw new Error(`missing: ${names.join(',')}`);
      }
      await (await dir.getFileHandle('package.json')).getFile();
    };
    window.probe.running = true;
    void (async () => {
      while (window.probe.running) {
        await look().catch((error) => window.probe.missing.push(error.message));
        window.probe.reads += 1;
      }
    })();
  }, bash);
  await page.send('Page.bringToFront');
  await shows(page, prompt);
  const script = Buffer.from(`${EXEC_LOOP}\n`).toString('base64');
  await run(
    page,
    `clear; rm -f /tmp/stop /tmp/loop /tmp/errs; echo ${script} | base64 -d > /usr/local/bin/exec-loop; chmod 755 /usr/local/bin/exec-loop; rm -f /root/loop-exit.txt; (exec-loop > /dev/null 2> /root/loop-err.txt; echo "exit=$?" > /root/loop-exit.txt) & echo looping-$((40 + 2))`
  );
  await shows(page, 'looping-42');
  await page.evaluate(async () => {
    globalThis.tmpAtStart = await (await navigator.storage.getDirectory()).getDirectoryHandle(
      'tmp'
    );
  });
  deploy();
  const result = await other.evaluate(
    () =>
      new Promise((resolve) => {
        const { port } = new SharedWorker('/installer.js', 'slicc-installer-2');
        port.onmessage = ({ data }) => {
          if ('progress' in data) return;
          resolve(data);
        };
        port.postMessage({
          id: 1,
          op: 'packages',
          args: {
            from: new URL('/packages/package-lock.json', location.href).href,
            base: 'opt/slicc/base',
          },
        });
      })
  );
  assert.ok(result.result?.downloaded >= 1, JSON.stringify(result));
  await run(page, 'clear; touch /tmp/stop; wait; cat /tmp/loop; echo stopped-$((40 + 2))');
  await shows(page, 'stopped-42', 120000);
  const stopped = (await screen(page)).replace(/\s+/g, ' ');
  const counted = (
    await read(page, 'tmp/loop').catch((error) => lostLoop(page, error, stopped))
  ).trim();
  const [, runs, failures] = counted.match(/loop n=(\d+) fail=(\d+)/) ?? [];
  assert.ok(Number(runs) > 0, counted);
  const errors = await read(page, 'tmp/errs').catch(() => '');
  assert.equal(Number(failures), 0, `${counted}\n${errors}`);
  const probe = await other.evaluate(() => {
    window.probe.running = false;
    return { reads: window.probe.reads, missing: window.probe.missing.slice(0, 5) };
  });
  assert.ok(probe.reads > 0);
  assert.deepEqual(probe.missing, []);
  assert.equal(await version(page), SHIPPED);
  assert.deepEqual(page.errors, []);
});

test('the BIOS installer replaces a command in place while seven runs: an exec that starts while one of its wasm and glue is new and the other old runs one version whole', async (t) => {
  const page = await chrome.page(t);
  await bootOlder(page);
  chrome.overrides.set('/hold.html', '<!doctype html><title>hold</title>');
  const other = await page.tab();
  await other.goto('/hold.html');
  await other.evaluate(
    (name) =>
      new Promise((resolve) => {
        const { port } = new SharedWorker('/installer.js', 'slicc-installer-2');
        window.installer = { port, held: null, result: null };
        new BroadcastChannel(name).onmessage = ({ data }) => {
          window.installer.held = data;
        };
        port.onmessage = ({ data }) => {
          if ('progress' in data) return;
          if (data.id === 1) resolve(data);
          else window.installer.result = data;
        };
        port.postMessage({ id: 1, op: 'hello' });
      }),
    HOLD
  );
  const installer = await installerWorker(t);
  assert.equal(await installer(`(${holdSecond})(${JSON.stringify(COMMAND)}, '${HOLD}')`), true);
  deploy();
  await other.evaluate(() =>
    window.installer.port.postMessage({
      id: 2,
      op: 'packages',
      args: {
        from: new URL('/packages/package-lock.json', location.href).href,
        base: 'opt/slicc/base',
      },
    })
  );
  const held = await other.until(() => window.installer.held ?? window.installer.result);
  assert.ok(
    COMMAND.includes(held),
    `the installer wasn't held at bash's files: ${JSON.stringify(held)}`
  );
  await page.send('Page.bringToFront');
  await shows(page, prompt);
  await run(
    page,
    `clear; bash -c 'echo exec-ok' > /tmp/held 2>&1; echo "held-$((40 + 2)) exit=$?"`
  );
  const seen = await page
    .within(
      60000,
      async (root) => {
        const { dock } = document.querySelector('slicc-app');
        const terminal = dock.api.panels
          .map(({ id }) => id)
          .findLast((id) => id.startsWith('terminal:'));
        if (dock.content(terminal).screen.textContent.includes('held-42')) return 'answered';
        const { pending = [] } = await navigator.locks.query();
        const waiting = pending.some(({ name, mode }) => mode === 'shared' && name.includes(root));
        return waiting && 'waiting';
      },
      `/${bash}`
    )
    .catch((error) => {
      throw new Error(`the exec neither answered nor waited for the package: ${error.message}`);
    });
  await installer('globalThis.releaseHold()');
  const result = await other.until(() => window.installer.result);
  assert.ok(result.result?.downloaded >= 1, JSON.stringify(result));
  await shows(page, 'held-42', 120000);
  const output = await read(page, 'tmp/held').catch((error) => `no /tmp/held: ${error.message}`);
  assert.equal(output.trim(), 'exec-ok', `the exec (${seen} while ${held} was held): ${output}`);
  assert.match(await screen(page), /held-42 exit=0/);
  assert.equal(await version(page), SHIPPED);
  assert.deepEqual(page.errors, []);
});
