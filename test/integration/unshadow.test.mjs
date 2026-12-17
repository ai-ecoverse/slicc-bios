import assert from 'node:assert/strict';
import { test } from 'node:test';
import { boot, ready, run, screen, shows } from './bios.mjs';
import { chrome, GLUE, install, MCPCAT, offer, pins, SHIPPED, sh } from './unshadow-fixture.mjs';

const BIN = '/usr/local/share/pnpm/bin';

test('a catalog package’s kernel command wins over the same package’s Node bin, whose link now points at /usr/bin, and a package with only a bin keeps it', {
  timeout: 20 * 60 * 1000,
}, async (t) => {
  const page = await chrome.page(t);
  offer();
  await page.init('() => { globalThis.sliccKernelDebug = true; }');
  const booting = Date.now();
  await boot(page);
  console.log(`unshadow: booted in ${Date.now() - booting} ms`);

  await install(page, 'mcpcat');
  const found = await sh(page, `command -v mcpcat; readlink ${BIN}/mcpcat`);
  assert.deepEqual(found, { code: '0', out: `${BIN}/mcpcat\n/usr/bin/mcpcat` });
  const version = await sh(page, 'mcpcat --version');
  assert.equal(version.code, '0', version.out);
  assert.match(version.out, /0\.16\.3/);

  await install(page, 'hot-glue');
  const kept = await sh(page, `test -e ${BIN}/hotglue || test -L ${BIN}/hotglue; echo $?`);
  assert.equal(kept.out, '0');
  assert.deepEqual(await sh(page, 'command -v hotglue'), { code: '0', out: `${BIN}/hotglue` });

  const listed = await sh(page, `ls ${BIN}; readlink ${BIN}/hotglue`);
  assert.match(listed.out, /^mcpcat$/m);
  assert.match(listed.out, /^hotglue$/m);
  assert.doesNotMatch(listed.out, /^\/usr\/bin\/hotglue$/m);
  assert.deepEqual(page.errors, []);
});

test('bios#715: a shell pnpm add -g, as root and as cone, leaves the package’s kernel command first on PATH, a package with only a bin keeps its link, and a Node link left from before is replaced at the next boot', {
  timeout: 20 * 60 * 1000,
}, async (t) => {
  const page = await chrome.page(t);
  offer();
  await page.init('() => { globalThis.sliccKernelDebug = true; }');
  await page.goto(`/#${new URLSearchParams({ users: 'enforce' })}`);
  await ready(page);
  const pnpm = `pnpm add -g --config.minimum-release-age=0 ${MCPCAT}@${SHIPPED} ${GLUE}@${pins[GLUE]}`;
  const node = 'head -c 19 "$PNPM_HOME/bin/mcpcat" 2>/dev/null | grep -q /usr/bin/env';
  const settle = `n=0; while ${node} && [ $n -lt 100 ]; do sleep 0.1; n=$((n + 1)); done; ${node} && echo still-node || echo settled-after-$n`;
  const look =
    'echo "found $(command -v mcpcat) $(command -v hotglue)"; echo "first $(head -n 1 "$(command -v mcpcat)" | cut -c1-19)"; mcpcat --version';
  const check = (text, bin) => {
    t.diagnostic(`${bin}: ${text.match(/settled-after-\d+|still-node/)?.[0]}`);
    assert.match(text, /added-0/, text);
    assert.match(text, /\nsettled-after-\d+\n/, text);
    assert.match(text, new RegExp(`found \\S+/mcpcat ${bin}/hotglue`), text);
    assert.doesNotMatch(text, /first #!\/usr\/bin\/env node/, text);
    assert.match(text, new RegExp(`\\n${SHIPPED.replaceAll('.', '\\.')}\\s`), text);
    assert.doesNotMatch(text, /bad interpreter/, text);
  };
  await run(
    page,
    `clear; ${pnpm} > /tmp/add.log 2>&1; echo added-$?; tail -c 300 /tmp/add.log; ${settle}; ${look}; echo root-$((40 + 2))`
  );
  await shows(page, 'root-42', 10 * 60 * 1000).catch(async (error) => {
    throw new Error(`${error.message}\n${await screen(page)}`);
  });
  const log = await sh(page, 'cat /tmp/add.log');
  check((await screen(page)).replace(/ {2,}/g, '\n') + log.out, BIN);

  const cone = '/home/cone/.local/share/pnpm/bin';
  const asCone = `PATH=$PNPM_HOME/bin:$PATH; ${pnpm} > /tmp/cone.log 2>&1; echo added-$?; ${settle}; ${look}`;
  await run(
    page,
    `clear; sudo -u cone bash -c '${asCone.replaceAll("'", "'\\''")}'; echo cone-$((40 + 2))`
  );
  await shows(page, 'cone-42', 10 * 60 * 1000);
  const coneLog = await sh(page, 'cat /tmp/cone.log');
  check((await screen(page)).replace(/ {2,}/g, '\n') + coneLog.out, cone);

  assert.equal((await sh(page, `rm -f ${BIN}/mcpcat; echo $?`)).out, '0');
  await page.evaluate(async (owner) => {
    let dir = await navigator.storage.getDirectory();
    for (const part of ['usr', 'local', 'share', 'pnpm', 'bin'])
      dir = await dir.getDirectoryHandle(part);
    const writable = await (await dir.getFileHandle('mcpcat', { create: true })).createWritable();
    await writable.write(`#!/usr/bin/env node\nimport '${owner}dist/host/mcpcat.mjs';\n`);
    await writable.close();
  }, '/usr/local/share/pnpm/global/v11/x/node_modules/@ai-ecoverse/mcpcat/');
  assert.equal((await sh(page, `head -c 19 ${BIN}/mcpcat`)).out, '#!/usr/bin/env node');
  await page.reload();
  await ready(page);
  const left = await sh(
    page,
    `n=0; until [ "$(readlink ${BIN}/mcpcat)" = /usr/bin/mcpcat ] || [ $n -ge 100 ]; do sleep 0.1; n=$((n + 1)); done; readlink ${BIN}/mcpcat || echo left`
  );
  assert.deepEqual(left, { code: '0', out: '/usr/bin/mcpcat' });
  assert.deepEqual(page.errors, []);
});

test('bios#823: pnpm add -g mcpcat && mcpcat in one command runs the kernel command at once and through the hashed path, remove -g leaves no link, and an admin’s link stays, as root and cone', {
  timeout: 20 * 60 * 1000,
}, async (t) => {
  const page = await chrome.page(t);
  offer();
  await page.init('() => { globalThis.sliccKernelDebug = true; }');
  await page.goto(`/#${new URLSearchParams({ users: 'enforce' })}`);
  await ready(page);
  const at = `${MCPCAT}@${SHIPPED}`;
  const steps = [
    `pnpm add -g --config.minimum-release-age=0 ${at} > /tmp/add-$(id -u).log 2>&1 && mcpcat --version`,
    'echo "hashed $(hash -t mcpcat)"',
    'ln -sf /usr/bin/bash "$PNPM_HOME/bin/bash"',
    'n=0; while head -c 19 "$PNPM_HOME/bin/mcpcat" 2>/dev/null | grep -q /usr/bin/env && [ $n -lt 100 ]; do sleep 0.1; n=$((n + 1)); done; echo "settled $(readlink "$PNPM_HOME/bin/mcpcat" || echo kernel)"',
    'mcpcat --version',
    `pnpm remove -g ${MCPCAT} > /tmp/remove-$(id -u).log 2>&1; echo removed-$?`,
    'n=0; while { [ -e "$PNPM_HOME/bin/mcpcat" ] || [ -L "$PNPM_HOME/bin/mcpcat" ]; } && [ $n -lt 100 ]; do sleep 0.1; n=$((n + 1)); done; ls -la "$PNPM_HOME/bin"; { [ -e "$PNPM_HOME/bin/mcpcat" ] || [ -L "$PNPM_HOME/bin/mcpcat" ]; } && echo link-left || echo no-link',
    'sleep 0.5; echo "kept $(readlink "$PNPM_HOME/bin/bash")"',
  ].join('; ');
  const version = SHIPPED.replaceAll('.', '\\.');
  const check = (text, bin, log) => {
    const [first, after = ''] = text.split(`settled ${bin === BIN ? '/usr/bin/mcpcat' : 'kernel'}`);
    assert.match(
      first,
      new RegExp(`^${version}$`, 'm'),
      `the first call didn't run mcpcat\n${text}\n${log}`
    );
    assert.doesNotMatch(first, /bad interpreter|No such file or directory/, `${text}\n${log}`);
    assert.match(first, new RegExp(`hashed ${bin}/mcpcat`), `${text}\n${log}`);
    assert.ok(after, `the Node link was never replaced\n${text}`);
    assert.match(after, new RegExp(`^${version}$`, 'm'), text);
    assert.match(after, /removed-0/, text);
    assert.match(after, /no-link/, text);
    assert.match(after, /kept \/usr\/bin\/bash/, text);
    assert.doesNotMatch(after, /bad interpreter|No such file or directory|link-left/, text);
  };
  await run(page, `clear; ${steps}; echo root-$((40 + 2))`);
  await shows(page, 'root-42', 10 * 60 * 1000).catch(async (error) => {
    throw new Error(`${error.message}\n${await screen(page)}`);
  });
  const rootLog = await sh(page, 'cat /tmp/add-0.log /tmp/remove-0.log');
  check((await screen(page)).replace(/ {2,}/g, '\n'), BIN, rootLog.out);

  const cone = '/home/cone/.local/share/pnpm/bin';
  await run(
    page,
    `clear; sudo -u cone bash -c '${`PATH=$PNPM_HOME/bin:$PATH; ${steps}`.replaceAll("'", "'\\''")}'; echo cone-$((40 + 2))`
  );
  await shows(page, 'cone-42', 10 * 60 * 1000).catch(async (error) => {
    throw new Error(`${error.message}\n${await screen(page)}`);
  });
  const coneLog = await sh(page, 'cat /tmp/add-1000.log /tmp/remove-1000.log');
  check((await screen(page)).replace(/ {2,}/g, '\n'), cone, coneLog.out);
  assert.deepEqual(page.errors, []);
});
