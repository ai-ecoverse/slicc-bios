import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ready } from './bios.mjs';
import { chrome, install, MCPCAT, offer, SHIPPED, sh } from './unshadow-fixture.mjs';

const QUIET = 10;

const SETTLED = 3;

const PROMPT = 30000;

const asCone = (script) => `sudo -u cone bash -c '${script.replaceAll("'", "'\\''")}'`;

const settled = (seen) => seen.length >= SETTLED && seen.slice(-SETTLED).every((n) => n <= QUIET);

async function pidGrowth(page) {
  const seen = [];
  const end = Date.now() + 60000;
  while (Date.now() < end && !settled(seen)) {
    const before = Number((await sh(page, 'echo $$')).out);
    await new Promise((resolve) => setTimeout(resolve, 5000));
    seen.push(Number((await sh(page, 'echo $$')).out) - before);
  }
  return seen;
}

function fixture(name, at) {
  const project = `$PNPM_HOME/global/v11/${at}`;
  const scoped = `@fixture/${name}`;
  const dir = `${project}/node_modules/${scoped}`;
  const entry = `"$PNPM_HOME/bin/${name}"`;
  const manifest = {
    name: scoped,
    version: '1.0.0',
    bin: { [name]: name },
    slicc: { abi: 'wasi', commands: { [name]: { script: name } } },
  };
  return [
    `mkdir -p "$PNPM_HOME/bin" "${dir}"`,
    `echo '${JSON.stringify({ dependencies: { [scoped]: '1.0.0' } })}' > "${project}/package.json"`,
    `echo '${JSON.stringify(manifest)}' > "${dir}/package.json"`,
    `printf '#!/bin/sh\\n# /node_modules/${scoped}/\\necho ${name}\\n' > "${dir}/${name}"`,
    `chmod 755 "${dir}/${name}"`,
    `n=0; until [ -e ${entry} ] || [ $n -ge 100 ]; do sleep 0.1; n=$((n + 1)); done`,
    `if [ -e ${entry} ]; then echo ${name}-entry-after-$n; else echo "no ${name} entry in $PNPM_HOME/bin after $n waits as uid $(id -u)"; ls -a "$PNPM_HOME/bin" "${project}" "${dir}"; exit 1; fi`,
  ];
}

const lockBinFile = (page, name) =>
  page.evaluate(
    async (name, shim) => {
      let dir = await navigator.storage.getDirectory();
      for (const part of ['home', 'cone', '.local', 'share', 'pnpm', 'bin'])
        dir = await dir.getDirectoryHandle(part);
      const handle = await dir.getFileHandle(name, { create: true });
      const writable = await handle.createWritable();
      await writable.write(shim);
      await writable.close();
      globalThis.unshadowLock = await handle.createWritable({ keepExistingData: true });
    },
    name,
    `#!/usr/bin/env node\nimport '/x/node_modules/@fixture/${name}/${name}';\n`
  );

test('bios#795: a user added after boot, whose pnpm home already holds a Node link, gets the kernel command without another write or a reload', {
  timeout: 20 * 60 * 1000,
}, async (t) => {
  const page = await chrome.page(t);
  offer();
  await page.init('() => { globalThis.sliccKernelDebug = true; }');
  await page.goto(`/#${new URLSearchParams({ users: 'enforce' })}`);
  await ready(page);
  const home = '/home/ada/.local/share/pnpm';
  const node = `head -c 19 ${home}/bin/mcpcat 2>/dev/null | grep -q /usr/bin/env`;
  const prepared = await sh(
    page,
    `mkdir -p ${home} && HOME=/home/ada PNPM_HOME=${home} PATH=${home}/bin:$PATH pnpm add -g --config.minimum-release-age=0 ${MCPCAT}@${SHIPPED} > /tmp/ada.log 2>&1; echo added-$?; ${node} && echo node-before; chown -R 1001:1001 /home/ada && chmod 710 /home/ada && echo owned`
  );
  assert.match(
    prepared.out,
    /added-0\nnode-before\nowned/,
    `${prepared.out}\n${(await sh(page, 'cat /tmp/ada.log')).out}`
  );
  const added = await sh(
    page,
    `echo 'ada:x:1001:1001::/home/ada:/bin/bash' >> /etc/passwd; n=0; while ${node} && [ $n -lt 100 ]; do sleep 0.1; n=$((n + 1)); done; ${node} && echo still-node || echo settled-after-$n; sudo -u ada bash -c 'PATH=$PNPM_HOME/bin:$PATH; mcpcat --version'`
  );
  t.diagnostic(added.out);
  assert.match(added.out, /^settled-after-\d+\n/, added.out);
  assert.match(added.out, new RegExp(`\\n${SHIPPED.replaceAll('.', '\\.')}$`), added.out);
  assert.deepEqual(page.errors, []);
});

test('bios#1153: a cone’s own kernel command that rm -f leaves in place, and a Node link in its bin under a real OPFS lock, start no loop, stop no other package’s pass, warn once and leave a panel install prompt', {
  timeout: 20 * 60 * 1000,
}, async (t) => {
  const page = await chrome.page(t);
  offer();
  await page.init('() => { globalThis.sliccKernelDebug = true; }');
  await page.goto(`/#${new URLSearchParams({ users: 'enforce' })}`);
  await ready(page);
  const idle = await pidGrowth(page);
  t.diagnostic(`new PIDs per 5 s before the fixture: ${idle.join(' ')}`);

  const entry = '"$PNPM_HOME/bin/selfish"';
  const made = await sh(
    page,
    asCone(
      [
        ...fixture('selfish', '0000'),
        `rm -f -- ${entry}; echo rm-$?`,
        `[ -e ${entry} ] && echo left`,
      ].join('; ')
    )
  );
  assert.match(
    made.out,
    /^selfish-entry-after-\d+$/m,
    `cone's own selfish entry never appeared in its pnpm bin, so rm -f didn't run: ${made.out}`
  );
  t.diagnostic(`rm -f on the kernel's own entry: ${made.out}`);
  assert.match(made.out, /\nleft$/, made.out);

  const noop = await pidGrowth(page);
  t.diagnostic(`new PIDs per 5 s with rm -f a no-op: ${noop.join(' ')}`);
  await install(page, 'hot-glue', { budget: PROMPT, stall: PROMPT });
  assert.ok(settled(noop), `the loop kept running: ${noop.join(' ')} new PIDs per 5 s`);

  await lockBinFile(page, 'stuck');
  await sh(page, asCone(fixture('stuck', '0001').join('; ')));
  const busy = async () => (await sh(page, asCone('rm -f -- "$PNPM_HOME/bin/stuck"'))).out;
  assert.match(await busy(), /Resource busy/);

  const node = 'head -c 19 "$PNPM_HOME/bin/mcpcat" 2>/dev/null | grep -q /usr/bin/env';
  const added = await sh(
    page,
    asCone(
      `PATH=$PNPM_HOME/bin:$PATH; pnpm add -g --config.minimum-release-age=0 ${MCPCAT}@${SHIPPED} > /tmp/cone.log 2>&1; echo added-$?; n=0; while ${node} && [ $n -lt 100 ]; do sleep 0.1; n=$((n + 1)); done; ${node} && echo still-node || echo settled-after-$n; mcpcat --version`
    )
  );
  t.diagnostic(added.out);
  const locked = await pidGrowth(page);
  t.diagnostic(`new PIDs per 5 s with the file locked: ${locked.join(' ')}`);
  assert.match(
    added.out,
    new RegExp(`added-0\\nsettled-after-\\d+\\n${SHIPPED.replaceAll('.', '\\.')}`),
    `${added.out}\n${(await sh(page, 'cat /tmp/cone.log')).out}`
  );
  assert.match(await busy(), /Resource busy/);
  assert.ok(settled(locked), `the loop kept running: ${locked.join(' ')} new PIDs per 5 s`);
  const warned = page.console.filter((line) => line.includes('Resource busy'));
  assert.ok(warned.length >= 1 && warned.length <= 3, warned.join('\n'));
  assert.deepEqual(page.errors, []);
});
